import type {
  BrowserAutomation,
  LocalBackend,
  SubagentManager,
} from "@vanta-prime/backends";
import type { MemoryStore } from "@vanta-prime/memory";
import type { CronScheduler } from "@vanta-prime/scheduler";
import type { AgentRuntime } from "@vanta-prime/runtime";
import type {
  SkillFrontmatter,
  SkillRegistry,
} from "@vanta-prime/skills";
import {
  approvalBackendForRequest,
  type ApprovalBackend,
  type ApprovalRequestInput,
} from "./approvals.js";

const MAX_OUTPUT_CHARS = 100_000;

export interface ToolSurfaceServices {
  skills: SkillRegistry;
  memory: MemoryStore;
  scheduler: CronScheduler;
  subagents: SubagentManager;
  /** For nested capability checks the runtime did not evaluate itself. */
  requestApproval?: (
    request: ApprovalRequestInput & {
      agentId: string;
      sessionId: string;
      backend: ApprovalBackend;
      source: string;
    }
  ) => Promise<boolean>;
  isRegulatoryMode?: () => boolean;
  onCronChanged?: () => void;
}

function requireString(
  args: Record<string, unknown>,
  key: string
): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Argument '${key}' must be a non-empty string.`);
  }
  return value;
}

function optionalString(
  args: Record<string, unknown>,
  key: string
): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Argument '${key}' must be a non-empty string when provided.`);
  }
  return value;
}

function optionalBoolean(
  args: Record<string, unknown>,
  key: string
): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(`Argument '${key}' must be a boolean when provided.`);
  }
  return value;
}

function optionalStringRecord(
  args: Record<string, unknown>,
  key: string
): Record<string, string> | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Argument '${key}' must be an object of string values.`);
  }
  const record: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw new Error(`Argument '${key}' must contain only string values.`);
    }
    record[k] = v;
  }
  return record;
}

function requiredSkillFrontmatter(args: Record<string, unknown>): SkillFrontmatter {
  const frontmatter: SkillFrontmatter = {
    name: requireString(args, "name"),
    description: requireString(args, "description"),
  };
  const compatibility = optionalString(args, "compatibility");
  if (compatibility !== undefined) frontmatter.compatibility = compatibility;
  const allowedTools = optionalString(args, "allowed-tools");
  if (allowedTools !== undefined) frontmatter["allowed-tools"] = allowedTools;
  const metadata = optionalStringRecord(args, "metadata");
  if (metadata !== undefined) frontmatter.metadata = metadata;
  return frontmatter;
}

function capOutput(value: string): string {
  if (value.length <= MAX_OUTPUT_CHARS) return value;
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n… output truncated`;
}

/**
 * Registers the core local tools on the runtime served by the gateway. Each
 * tool carries its required capability key; AgentRuntime's policy pipeline
 * blocks it when OFF, asks the operator when enabled in ask mode, and redacts
 * output before returning it to the model.
 */
export function registerCoreTools(
  runtime: AgentRuntime,
  localBackend: LocalBackend,
  browserAutomation: BrowserAutomation,
  services: ToolSurfaceServices
): void {
  runtime.registerTool({
    name: "fs_read",
    description: "Read a UTF-8 text file inside the workspace.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      return capOutput(await localBackend.readFile(relPath));
    },
  });

  runtime.registerTool({
    name: "fs_write",
    description: "Write UTF-8 text to a file inside the workspace.",
    requiredCapability: "filesystem.writeWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        content: { type: "string", description: "Complete file content." },
      },
      required: ["path", "content"],
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      const content = typeof args.content === "string" ? args.content : "";
      await localBackend.writeFile(relPath, content);
      return JSON.stringify({
        written: true,
        path: relPath,
        bytes: Buffer.byteLength(content, "utf8"),
      });
    },
  });

  runtime.registerTool({
    name: "fs_delete",
    description:
      "Delete one regular file inside the workspace. Does not delete directories or follow symlinks.",
    requiredCapability: "filesystem.deleteWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      await localBackend.deleteFile(relPath);
      return JSON.stringify({ deleted: true, path: relPath });
    },
  });

  runtime.registerTool({
    name: "shell_exec",
    description: "Run a shell command in the workspace.",
    requiredCapability: "shell.localExec",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        cwd: { type: "string", description: "Workspace-relative working directory." },
        timeoutMs: { type: "number", description: "Timeout in milliseconds." },
      },
      required: ["command"],
    },
    async execute(args) {
      const command = requireString(args, "command");
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const requested =
        typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? args.timeoutMs
          : 30_000;
      const timeoutMs = Math.min(60_000, Math.max(100, Math.trunc(requested)));
      const result = await localBackend.exec(command, { cwd, timeoutMs });
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "browser_navigate",
    description:
      "Navigate an isolated Chromium page to an allowlisted HTTP/HTTPS URL and return a capped text excerpt.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Allowlisted HTTP or HTTPS URL." },
      },
      required: ["url"],
    },
    async execute(args, ctx) {
      const url = requireString(args, "url");
      const page = await browserAutomation.navigate(ctx.sessionId, url);
      return JSON.stringify(page);
    },
  });

  runtime.registerTool({
    name: "browser_click",
    description: "Click an element by CSS selector in the active browser page.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector for the element to click." },
      },
      required: ["selector"],
    },
    async execute(args, ctx) {
      const selector = requireString(args, "selector");
      return JSON.stringify(await browserAutomation.click(ctx.sessionId, selector));
    },
  });

  runtime.registerTool({
    name: "browser_type",
    description: "Fill a CSS-selected form field with text in the active browser page.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS selector for the form field." },
        text: { type: "string", description: "Text to enter (max 4000 characters)." },
      },
      required: ["selector", "text"],
    },
    async execute(args, ctx) {
      const selector = requireString(args, "selector");
      const text = typeof args.text === "string" ? args.text : "";
      return JSON.stringify(await browserAutomation.type(ctx.sessionId, selector, text));
    },
  });

  runtime.registerTool({
    name: "browser_page_text",
    description: "Return a capped text excerpt from the active browser page.",
    requiredCapability: "browser.automation",
    requiredCapabilities: ["browser.automation", "network.outboundHttp"],
    parameters: { type: "object", properties: {} },
    async execute(_args, ctx) {
      return JSON.stringify(await browserAutomation.pageText(ctx.sessionId));
    },
  });

  runtime.registerTool({
    name: "browser_screenshot",
    description:
      "Save a PNG screenshot of the active browser page into the workspace (max 2 MB).",
    requiredCapability: "browser.automation",
    requiredCapabilities: [
      "browser.automation",
      "network.outboundHttp",
      "filesystem.writeWorkspace",
    ],
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative PNG output path." },
      },
      required: ["path"],
    },
    async execute(args, ctx) {
      const relPath = requireString(args, "path");
      const bytes = await browserAutomation.screenshot(ctx.sessionId);
      await localBackend.writeBytes(relPath, bytes);
      return JSON.stringify({
        saved: true,
        path: relPath,
        bytes: bytes.byteLength,
        width: 1280,
        height: 720,
      });
    },
  });

  runtime.registerTool({
    name: "web_fetch",
    description: "Fetch an HTTP or HTTPS URL and return its response body as text.",
    requiredCapability: "network.outboundHttp",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "HTTP or HTTPS URL to fetch." },
      },
      required: ["url"],
    },
    async execute(args) {
      const rawUrl = requireString(args, "url");
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        throw new Error("url must be a valid HTTP or HTTPS URL.");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Only http and https URLs are supported.");
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          redirect: "follow",
        });
        const text = await response.text();
        return JSON.stringify({
          status: response.status,
          contentType: response.headers.get("content-type"),
          body: capOutput(text),
          truncated: text.length > MAX_OUTPUT_CHARS,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  });

  runtime.registerTool({
    name: "subagent_spawn",
    description:
      "Create an isolated child agent workspace and run record for one task.",
    requiredCapability: "subagents.spawn",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task for the child agent." },
        backendKind: {
          type: "string",
          enum: ["local", "docker", "ssh"],
          description: "Isolation backend; defaults to local.",
        },
      },
      required: ["task"],
    },
    async execute(args, ctx) {
      const task = requireString(args, "task");
      const rawBackend = optionalString(args, "backendKind") ?? "local";
      if (rawBackend !== "local" && rawBackend !== "docker" && rawBackend !== "ssh") {
        throw new Error("Argument 'backendKind' must be 'local', 'docker', or 'ssh'.");
      }
      const backendKind = rawBackend;
      const result = await services.subagents.spawn({
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        task,
        backendKind,
        regulatoryMode: services.isRegulatoryMode?.() ?? false,
        skipSpawnGate: true,
        approval: services.requestApproval
          ? (request) =>
              services.requestApproval!({
                toolName: request.toolName,
                args: request.args,
                summary: request.summary,
                riskLevel: request.riskLevel,
                agentId: ctx.agentId,
                sessionId: ctx.sessionId,
                backend: approvalBackendForRequest(
                  request.toolName,
                  request.args
                ),
                source: ctx.approvalSource ?? "agent.prompt",
              })
          : undefined,
      });
      if (!result.spawned || !result.run) {
        return JSON.stringify({
          spawned: false,
          blockedReason: result.blockedReason ?? "Subagent spawn failed",
        });
      }
      return JSON.stringify({
        spawned: true,
        runId: result.run.runId,
        workspacePath: result.run.workspacePath,
        backend: backendKind,
      });
    },
  });

  runtime.registerTool({
    name: "memory_write",
    description:
      "Append a heading and note to this agent's curated memory or the current daily note.",
    requiredCapability: "memory.autoPersist",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: ["curated", "daily"],
          description: "Memory store to update.",
        },
        heading: { type: "string", description: "Markdown heading for the note." },
        content: { type: "string", description: "Note content to append." },
      },
      required: ["target", "heading", "content"],
    },
    async execute(args, ctx) {
      const target = requireString(args, "target");
      if (target !== "curated" && target !== "daily") {
        throw new Error("Argument 'target' must be 'curated' or 'daily'.");
      }
      const heading = requireString(args, "heading");
      const content = requireString(args, "content");
      const result = await services.memory.writeMemoryNote({
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        target,
        heading,
        content,
        regulatoryMode: services.isRegulatoryMode?.() ?? false,
        skipPolicy: true,
      });
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "skill_write",
    description:
      "Create or update a SKILL.md file in the workspace skills directory.",
    requiredCapability: "skills.selfModify",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Lowercase skill name." },
        description: { type: "string", description: "Short skill description." },
        body: { type: "string", description: "Markdown instructions for the skill." },
        compatibility: { type: "string", description: "Optional compatibility note." },
        "allowed-tools": {
          type: "string",
          description: "Optional tool allowlist for the skill.",
        },
        metadata: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional string metadata.",
        },
      },
      required: ["name", "description", "body"],
    },
    async execute(args, ctx) {
      const frontmatter = requiredSkillFrontmatter(args);
      const body = requireString(args, "body");
      const result = await services.skills.saveSkill({
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        frontmatter,
        body,
        regulatoryMode: services.isRegulatoryMode?.() ?? false,
        skipPolicy: true,
      });
      return JSON.stringify(result);
    },
  });

  runtime.registerTool({
    name: "cron_create",
    description: "Create a scheduled job that runs a prompt on a cron schedule.",
    requiredCapability: "scheduler.cronWrite",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Job name." },
        cronExpr: { type: "string", description: "Standard five-field cron expression." },
        prompt: { type: "string", description: "Prompt to run on schedule." },
        timezone: { type: "string", description: "IANA timezone; defaults to UTC." },
        regulatoryMode: {
          type: "boolean",
          description: "Whether the scheduled run uses regulatory mode.",
        },
        targetChannel: {
          type: "string",
          description: "Delivery channel; defaults to web.",
        },
        targetRecipient: {
          type: "string",
          description: "Optional recipient for external channels.",
        },
      },
      required: ["name", "cronExpr", "prompt"],
    },
    async execute(args, ctx) {
      const name = requireString(args, "name").trim();
      const cronExpr = requireString(args, "cronExpr");
      const prompt = requireString(args, "prompt").trim();
      const timezone = optionalString(args, "timezone") ?? "UTC";
      const regulatoryMode = optionalBoolean(args, "regulatoryMode") ?? false;
      const targetChannel = optionalString(args, "targetChannel") ?? "web";
      const targetRecipient = optionalString(args, "targetRecipient");
      if (name.length === 0) throw new Error("Argument 'name' must not be blank.");
      if (prompt.length === 0) throw new Error("Argument 'prompt' must not be blank.");
      const result = await services.scheduler.createJob({
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        name,
        cronExpr,
        timezone,
        prompt,
        regulatoryMode,
        gateRegulatoryMode: services.isRegulatoryMode?.() ?? false,
        targetChannel,
        targetRecipient,
        skipPolicy: true,
      });
      if (result.created) services.onCronChanged?.();
      return capOutput(JSON.stringify(result));
    },
  });

  runtime.registerTool({
    name: "cron_delete",
    description: "Delete one scheduled job by id.",
    requiredCapability: "scheduler.cronWrite",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Scheduled job id." },
      },
      required: ["id"],
    },
    policyArgs(args) {
      const id = typeof args.id === "string" ? args.id : "";
      const job = id ? services.scheduler.getJob(id) : undefined;
      if (!job) return { ...args };
      return { ...args, name: job.name, cronExpr: job.cronExpr };
    },
    async execute(args, ctx) {
      const id = requireString(args, "id");
      const result = await services.scheduler.deleteJob(id, {
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        regulatoryMode: services.isRegulatoryMode?.() ?? false,
        skipPolicy: true,
      });
      if (result.deleted) services.onCronChanged?.();
      return capOutput(JSON.stringify(result));
    },
  });
}
