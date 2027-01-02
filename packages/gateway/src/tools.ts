import path from "node:path";
import {
  assertAgentWorkspacePath,
  canonicalizeExisting,
  isWithinRoot,
} from "@vanta-prime/agents";
import type {
  BrowserAutomation,
  LocalBackend,
  SubagentManager,
} from "@vanta-prime/backends";
import type { GeneralSubagentManager } from "./subagents/manager.js";
import type { MemoryStore } from "@vanta-prime/memory";
import { verifyMemoryNoteContent } from "@vanta-prime/memory";
import { hostMatchesAllowlist, type AuditLog, type PolicyEngine } from "@vanta-prime/policy";
import type {
  AgentRuntime,
  PropertyCheckResult,
  RegisteredTool,
} from "@vanta-prime/runtime";
import {
  isProtectedControlPath,
  protectedControlPathReason,
  readWorkspaceFileBytes,
  FallbackTracker,
  type ArtifactPostCheckResult,
  type EvidenceStore,
  type SkillMarkdownValidator,
  type SnapshotStore,
  type Verifier,
} from "@vanta-prime/verify";
import type { LessonListFilter, LessonsStore } from "@vanta-prime/improve";
import type { MediaGenerateService } from "@vanta-prime/media";
import { captureFailureEvidence } from "./evidenceCapture.js";
import type { CronScheduler } from "@vanta-prime/scheduler";
import type {
  SkillFrontmatter,
  SkillRegistry,
} from "@vanta-prime/skills";
import {
  approvalBackendForRequest,
  type ApprovalBackend,
  type ApprovalRequestInput,
} from "./approvals.js";
import { executeWebFetch, type WebFetchSeams } from "./webFetch.js";

const MAX_OUTPUT_CHARS = 100_000;

export interface ToolSurfaceServices {
  skills: SkillRegistry;
  memory: MemoryStore;
  scheduler: CronScheduler;
  subagents: SubagentManager;
  generalSubagents?: GeneralSubagentManager;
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
  getNetworkAllowlist?: () => readonly string[];
  webFetch?: WebFetchSeams;
  snapshots?: SnapshotStore;
  workspaceRoot?: string;
  verifier?: Verifier;
  policy?: PolicyEngine;
  evidenceStore?: EvidenceStore;
  lessonsStore?: LessonsStore;
  audit?: AuditLog;
  skillValidator?: SkillMarkdownValidator;
  mediaGenerate?: MediaGenerateService;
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

const DESTRUCTIVE_SHELL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\brm\s+(?:-[A-Za-z]+\s+)*-[A-Za-z]*r[A-Za-z]*\s+\/(?:\s|$|\*)/i, label: "rm -rf /" },
  { pattern: /\brm\s+[^;&|]*--no-preserve-root/i, label: "rm --no-preserve-root" },
  { pattern: /\bmkfs(?:\.[a-z0-9]+)?\b/i, label: "mkfs" },
  { pattern: /\bdd\s+if=/i, label: "dd if=" },
  { pattern: /:\(\)\s*\{[^}]*\|[^}]*&[^}]*\}/, label: "fork bomb" },
  { pattern: /\b(?:curl|wget)\b[^|;&]*\|\s*(?:sh|bash|zsh|dash)\b/i, label: "curl|sh pipe" },
  { pattern: /\b(?:sudo|su)\b/, label: "privilege escalation (sudo/su)" },
  { pattern: /\bchmod\s+-R\s+777\s+\/(?:\s|$)/i, label: "chmod -R 777 /" },
];

const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function pass(): PropertyCheckResult {
  return { passed: true };
}

function fail(reason: string): PropertyCheckResult {
  return { passed: false, reason };
}

function requireNonEmptyStringArg(
  args: Record<string, unknown>,
  key: string
): PropertyCheckResult {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    return fail(`Argument '${key}' must be a non-empty string.`);
  }
  if (value.includes("\0")) {
    return fail(`Argument '${key}' must not contain NUL bytes.`);
  }
  return pass();
}

function verifyWorkspacePath(args: Record<string, unknown>): PropertyCheckResult {
  const pathCheck = requireNonEmptyStringArg(args, "path");
  if (!pathCheck.passed) return pathCheck;
  const relPath = args.path as string;
  if (path.isAbsolute(relPath)) {
    return fail("Workspace paths must be relative.");
  }
  if (isProtectedControlPath(relPath) || isLessonsStorePath(relPath)) {
    return fail(
      isLessonsStorePath(relPath)
        ? `Access to lessons store path '${relPath}' is blocked.`
        : protectedControlPathReason(relPath)
    );
  }
  return pass();
}

function isLessonsStorePath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalized || normalized === ".") return false;
  const first = normalized.split("/").filter(Boolean)[0];
  return first === "improve";
}

async function postCheckWrittenArtifact(
  services: FileToolServices,
  input: {
    path: string;
    sessionId: string;
    agentId: string;
    toolName: string;
  }
): Promise<ArtifactPostCheckResult | undefined> {
  if (!services.verifier || !services.workspaceRoot) return undefined;
  const request = {
    path: input.path,
    workspaceRoot: services.workspaceRoot,
    sessionId: input.sessionId,
    agentId: input.agentId,
    toolName: input.toolName,
    regulatoryMode: services.isRegulatoryMode?.() ?? false,
    skillValidator: services.skillValidator,
  };
  let result = await services.verifier.postCheck(request);
  if (!result.ok && result.failureClass === "unread_output") {
    const tracker = new FallbackTracker(input.sessionId);
    const decision = tracker.consume({
      toolName: input.toolName,
      targetKey: input.path,
      failureClass: "unread_output",
    });
    if (decision.allowed) {
      result = await services.verifier.postCheck(request);
    }
  }
  if (services.policy) {
    const excerpt = JSON.stringify({
      status: result.status,
      path: result.path,
      artifactSha256: result.artifactSha256,
      failureClass: result.failureClass,
      summary: result.summary,
    });
    await services.policy.redactOutput(
      {
        agentId: input.agentId,
        sessionId: input.sessionId,
        toolName: input.toolName,
        args: { path: input.path },
        backend: "local",
        regulatoryMode: services.isRegulatoryMode?.() ?? false,
      },
      excerpt
    );
  }
  if (!result.ok && services.evidenceStore && services.policy && services.audit) {
    await captureFailureEvidence(
      {
        store: services.evidenceStore,
        policy: services.policy,
        audit: services.audit,
      },
      {
        source: "post_check_fail",
        sessionId: input.sessionId,
        agentId: input.agentId,
        failureClass: result.failureClass,
        summary: result.summary,
        toolName: input.toolName,
        artifactHashes: result.artifactSha256
          ? [
              {
                path: result.path,
                sha256: result.artifactSha256,
                status: "POST_CHECK_FAIL",
              },
            ]
          : [],
        trajectoryExcerpts: [
          {
            step: 1,
            kind: "tool_call",
            content: `${input.toolName} ${input.path}`,
          },
          {
            step: 2,
            kind: "gate_result",
            content: `${result.status} ${result.summary}`,
          },
        ],
      }
    );
  }
  return result;
}

function recordWriteSnapshot(
  services: FileToolServices,
  input: {
    path: string;
    beforeContent: Buffer | null;
    afterContent: Buffer | string | null;
    sessionId: string;
    agentId: string;
    toolName: string;
    proposalId?: string;
  }
): void {
  services.snapshots?.takeSnapshot(input);
}

function verifyHttpUrl(
  args: Record<string, unknown>,
  allowlist: readonly string[] | undefined
): PropertyCheckResult {
  const urlCheck = requireNonEmptyStringArg(args, "url");
  if (!urlCheck.passed) return urlCheck;
  let parsed: URL;
  try {
    parsed = new URL(args.url as string);
  } catch {
    return fail("Argument 'url' must be a valid URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return fail("Only http and https URLs are supported.");
  }
  if (allowlist && allowlist.length > 0 && !hostMatchesAllowlist(parsed.hostname, allowlist)) {
    return fail(`Host '${parsed.hostname}' is not in the outbound domain allowlist.`);
  }
  return pass();
}

function parseJsonResult(result: unknown): Record<string, unknown> | null {
  if (typeof result !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(result);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

type FileToolServices = Pick<
  ToolSurfaceServices,
  | "snapshots"
  | "workspaceRoot"
  | "verifier"
  | "policy"
  | "evidenceStore"
  | "audit"
  | "skillValidator"
  | "isRegulatoryMode"
>;

/** Services behind each core file tool, reused for per-bot file tools. */
const coreFileServices = new WeakMap<RegisteredTool, FileToolServices>();

function registerFileTools(
  runtime: Pick<AgentRuntime, "registerTool">,
  localBackend: LocalBackend,
  services: FileToolServices,
  snapshotPath: (relPath: string) => string = (relPath) => relPath
): void {
  runtime.registerTool({
    name: "fs_read",
    description: "Read a UTF-8 text file inside the workspace.",
    requiredCapability: "filesystem.readWorkspace",
    idempotent: true,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    },
    verify(args) {
      return verifyWorkspacePath(args);
    },
    postVerify(_args, result) {
      return typeof result === "string"
        ? pass()
        : fail("fs_read must return text.");
    },
    async execute(args) {
      const relPath = requireString(args, "path");
      if (isProtectedControlPath(relPath) || isLessonsStorePath(relPath)) {
        throw new Error(
          isLessonsStorePath(relPath)
            ? `Access to lessons store path '${relPath}' is blocked.`
            : protectedControlPathReason(relPath)
        );
      }
      return capOutput(await localBackend.readFile(relPath));
    },
  });

  runtime.registerTool({
    name: "fs_write",
    description: "Write UTF-8 text to a file inside the workspace.",
    requiredCapability: "filesystem.writeWorkspace",
    idempotent: false,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
        content: { type: "string", description: "Complete file content." },
      },
      required: ["path", "content"],
    },
    verify(args) {
      const pathCheck = verifyWorkspacePath(args);
      if (!pathCheck.passed) return pathCheck;
      if (typeof args.content !== "string") {
        return fail("Argument 'content' must be a string.");
      }
      return pass();
    },
    postVerify(_args, result) {
      const parsed = parseJsonResult(result);
      if (!parsed || parsed.written !== true) {
        return fail("fs_write did not report a successful write.");
      }
      return pass();
    },
    async execute(args, ctx) {
      const relPath = requireString(args, "path");
      if (isProtectedControlPath(relPath) || isLessonsStorePath(relPath)) {
        throw new Error(
          isLessonsStorePath(relPath)
            ? `Access to lessons store path '${relPath}' is blocked.`
            : protectedControlPathReason(relPath)
        );
      }
      const content = typeof args.content === "string" ? args.content : "";
      const beforeContent = services.workspaceRoot
        ? readWorkspaceFileBytes(services.workspaceRoot, relPath)
        : null;
      await localBackend.writeFile(relPath, content);
      recordWriteSnapshot(services, {
        path: snapshotPath(relPath),
        beforeContent,
        afterContent: content,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        toolName: "fs_write",
        proposalId: ctx.proposalId,
      });
      const postCheck = await postCheckWrittenArtifact(services, {
        path: relPath,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        toolName: "fs_write",
      });
      return JSON.stringify({
        written: true,
        path: relPath,
        bytes: Buffer.byteLength(content, "utf8"),
        ...(postCheck
          ? {
              postCheck: {
                ok: postCheck.ok,
                status: postCheck.status,
                path: postCheck.path,
                artifactSha256: postCheck.artifactSha256,
                failureClass: postCheck.failureClass,
                checks: postCheck.checks,
                summary: postCheck.summary,
              },
            }
          : {}),
      });
    },
  });

  runtime.registerTool({
    name: "fs_delete",
    description:
      "Delete one regular file inside the workspace. Does not delete directories or follow symlinks.",
    requiredCapability: "filesystem.deleteWorkspace",
    idempotent: false,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace-relative file path." },
      },
      required: ["path"],
    },
    verify(args) {
      return verifyWorkspacePath(args);
    },
    postVerify(_args, result) {
      const parsed = parseJsonResult(result);
      if (!parsed || parsed.deleted !== true) {
        return fail("fs_delete did not report a successful delete.");
      }
      return pass();
    },
    async execute(args, ctx) {
      const relPath = requireString(args, "path");
      if (isProtectedControlPath(relPath) || isLessonsStorePath(relPath)) {
        throw new Error(
          isLessonsStorePath(relPath)
            ? `Access to lessons store path '${relPath}' is blocked.`
            : protectedControlPathReason(relPath)
        );
      }
      const beforeContent = services.workspaceRoot
        ? readWorkspaceFileBytes(services.workspaceRoot, relPath)
        : null;
      await localBackend.deleteFile(relPath);
      recordWriteSnapshot(services, {
        path: snapshotPath(relPath),
        beforeContent,
        afterContent: null,
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        toolName: "fs_delete",
        proposalId: ctx.proposalId,
      });
      return JSON.stringify({ deleted: true, path: relPath });
    },
  });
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
  registerFileTools(
    {
      registerTool(tool) {
        coreFileServices.set(tool, services);
        runtime.registerTool(tool);
      },
    },
    localBackend,
    services
  );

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
    verify(args) {
      const commandCheck = requireNonEmptyStringArg(args, "command");
      if (!commandCheck.passed) return commandCheck;
      const command = args.command as string;
      for (const { pattern, label } of DESTRUCTIVE_SHELL_PATTERNS) {
        if (pattern.test(command)) {
          return fail(`Shell command matched blocked safety pattern (${label}).`);
        }
      }
      if (args.cwd !== undefined) {
        if (typeof args.cwd !== "string" || args.cwd.includes("\0")) {
          return fail("Argument 'cwd' must be a string without NUL bytes.");
        }
        if (path.isAbsolute(args.cwd)) {
          return fail("Argument 'cwd' must be workspace-relative.");
        }
      }
      return pass();
    },
    postVerify(_args, result) {
      const parsed = parseJsonResult(result);
      if (!parsed) return fail("shell_exec must return a JSON result.");
      return pass();
    },
    async execute(args, ctx) {
      const command = requireString(args, "command");
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const requested =
        typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? args.timeoutMs
          : 30_000;
      let timeoutMs = Math.min(60_000, Math.max(100, Math.trunc(requested)));
      if (typeof ctx.deadlineAt === "number" && Number.isFinite(ctx.deadlineAt)) {
        const remaining = Math.max(100, ctx.deadlineAt - Date.now());
        timeoutMs = Math.min(timeoutMs, remaining);
      }
      const result = await localBackend.exec(command, {
        cwd,
        timeoutMs,
        signal: ctx.signal,
      });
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
    verify(args, ctx) {
      return verifyHttpUrl(args, ctx.networkAllowlist ?? services.getNetworkAllowlist?.());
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
    verify(args) {
      return requireNonEmptyStringArg(args, "selector");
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
    verify(args) {
      const selectorCheck = requireNonEmptyStringArg(args, "selector");
      if (!selectorCheck.passed) return selectorCheck;
      if (typeof args.text !== "string") {
        return fail("Argument 'text' must be a string.");
      }
      if (args.text.length > 4000) {
        return fail("Argument 'text' must be at most 4000 characters.");
      }
      return pass();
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
    verify() {
      return pass();
    },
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
    verify(args) {
      const pathCheck = verifyWorkspacePath(args);
      if (!pathCheck.passed) return pathCheck;
      const relPath = args.path as string;
      if (!relPath.toLowerCase().endsWith(".png")) {
        return fail("Screenshot path must end with .png.");
      }
      return pass();
    },
    postVerify(_args, result) {
      const parsed = parseJsonResult(result);
      if (!parsed || parsed.saved !== true) {
        return fail("browser_screenshot did not report a saved file.");
      }
      return pass();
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
    idempotent: true,
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "HTTP or HTTPS URL to fetch." },
      },
      required: ["url"],
    },
    verify(args, ctx) {
      return verifyHttpUrl(args, ctx.networkAllowlist ?? services.getNetworkAllowlist?.());
    },
    postVerify(_args, result) {
      return typeof result === "string"
        ? pass()
        : fail("web_fetch must return text.");
    },
    async execute(args, ctx) {
      const rawUrl = requireString(args, "url");
      return executeWebFetch(rawUrl, {
        ...services.webFetch,
        getAllowlist: services.getNetworkAllowlist,
        maxOutputChars:
          services.webFetch?.maxOutputChars ?? MAX_OUTPUT_CHARS,
        signal: ctx.signal,
      });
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
        prompt: { type: "string", description: "Prompt for a generalized subagent." },
        name: { type: "string", description: "Subagent name." },
        allowedCapabilities: {
          type: "array",
          items: { type: "string" },
          description: "Capability subset; never widens beyond the parent.",
        },
        allowedTools: {
          type: "array",
          items: { type: "string" },
          description: "Tool allowlist intersected with the parent tools.",
        },
        isolation: {
          type: "string",
          enum: ["in-process-restricted", "docker"],
        },
        budget: { type: "object" },
        backendKind: {
          type: "string",
          enum: ["local", "docker", "ssh"],
          description: "Isolation backend; defaults to local, or docker for defender.",
        },
        role: {
          type: "string",
          enum: ["worker", "defender"],
          description: "Child role. Defender children are read-only.",
        },
      },
    },
    resolveBackend(args) {
      if (args.backendKind === "docker" || args.backendKind === "ssh" || args.backendKind === "local") {
        return args.backendKind;
      }
      return args.role === "defender" ? "docker" : "local";
    },
    verify(args) {
      const hasPrompt =
        (typeof args.prompt === "string" && args.prompt.trim().length > 0) ||
        (typeof args.task === "string" && args.task.trim().length > 0);
      if (!hasPrompt) {
        return fail("Argument 'prompt' or 'task' must be a non-empty string.");
      }
      if (typeof args.task === "string" && args.task.trim().length > 0) {
        const taskCheck = requireNonEmptyStringArg(args, "task");
        if (!taskCheck.passed) return taskCheck;
      }
      if (args.backendKind !== undefined) {
        if (
          args.backendKind !== "local" &&
          args.backendKind !== "docker" &&
          args.backendKind !== "ssh"
        ) {
          return fail("Argument 'backendKind' must be 'local', 'docker', or 'ssh'.");
        }
      }
      if (args.role !== undefined && args.role !== "worker" && args.role !== "defender") {
        const generalized =
          typeof args.prompt === "string" ||
          Array.isArray(args.allowedCapabilities) ||
          Array.isArray(args.allowedTools);
        if (!generalized || typeof args.role !== "string" || args.role.trim().length === 0) {
          return fail("Argument 'role' must be 'worker' or 'defender'.");
        }
      }
      return pass();
    },
    async execute(args, ctx) {
      if (ctx.sessionId.startsWith("cron_") || ctx.agentId.startsWith("subagent:")) {
        throw new Error("subagent_spawn is not available in cron or subagent turns.");
      }
      if (ctx.agentContext?.isolate && !ctx.agentContext.profile) {
        throw new Error(
          "AGENT_CAPABILITY_DENIED: isolated agent spawn requires the parent AgentContext."
        );
      }
      if (ctx.agentContext?.isolate && !services.generalSubagents) {
        throw new Error(
          "AGENT_CAPABILITY_DENIED: isolated agent spawn cannot propagate caller context."
        );
      }
      if (
        services.generalSubagents &&
        (ctx.agentContext?.isolate ||
          typeof args.prompt === "string" ||
          Array.isArray(args.allowedCapabilities) ||
          Array.isArray(args.allowedTools) ||
          args.isolation === "docker" ||
          args.isolation === "in-process-restricted")
      ) {
        const spawned = await services.generalSubagents.spawn(
          {
            ...args,
            parentSessionId: ctx.sessionId,
            prompt:
              typeof args.prompt === "string"
                ? args.prompt
                : typeof args.task === "string"
                  ? args.task
                  : "",
          },
          ctx.agentId,
          {
            wait: args.wait === false ? false : true,
            parentContext: ctx.agentContext,
          }
        );
        return spawned.output ?? JSON.stringify(spawned.record);
      }
      const task = requireString(args, "task");
      const role = args.role === "defender" ? "defender" : "worker";
      const rawBackend =
        optionalString(args, "backendKind") ?? (role === "defender" ? "docker" : "local");
      if (rawBackend !== "local" && rawBackend !== "docker" && rawBackend !== "ssh") {
        throw new Error("Argument 'backendKind' must be 'local', 'docker', or 'ssh'.");
      }
      const backendKind = rawBackend;
      const result = await services.subagents.spawn({
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        task,
        backendKind,
        role,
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
        role,
        findings: result.report?.findings,
        summary: result.report?.summary,
      });
    },
  });

  registerMemoryTool(runtime, services);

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
    verify(args) {
      const nameCheck = requireNonEmptyStringArg(args, "name");
      if (!nameCheck.passed) return nameCheck;
      if (!SKILL_NAME_REGEX.test(args.name as string)) {
        return fail("Must be lowercase alphanumeric with hyphens");
      }
      const descriptionCheck = requireNonEmptyStringArg(args, "description");
      if (!descriptionCheck.passed) return descriptionCheck;
      return requireNonEmptyStringArg(args, "body");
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
        verificationTicket: ctx.verificationTicket,
        proposalArgs: args,
        proposalId: ctx.proposalId,
      });
      const skillPath =
        typeof result.path === "string" && result.path.length > 0
          ? path.isAbsolute(result.path) && services.workspaceRoot
            ? path.relative(services.workspaceRoot, result.path)
            : result.path
          : `skills/${frontmatter.name}/SKILL.md`;
      const postCheck =
        result.saved === true
          ? await postCheckWrittenArtifact(services, {
              path: skillPath,
              sessionId: ctx.sessionId,
              agentId: ctx.agentId,
              toolName: "skill_write",
            })
          : undefined;
      return JSON.stringify({
        ...result,
        ...(postCheck
          ? {
              postCheck: {
                ok: postCheck.ok,
                status: postCheck.status,
                path: postCheck.path,
                artifactSha256: postCheck.artifactSha256,
                failureClass: postCheck.failureClass,
                checks: postCheck.checks,
                summary: postCheck.summary,
              },
            }
          : {}),
      });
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
        missedRunPolicy: {
          type: "string",
          description: "Missed-run policy: skip, run_once, or catch_up.",
        },
        maxCatchUpRuns: {
          type: "number",
          description: "Bound for catch_up. Defaults to 3 and cannot be unbounded.",
        },
        deliverTo: {
          type: "object",
          description: "External channel delivery target with channelId and recipient.",
        },
      },
      required: ["name", "cronExpr", "prompt"],
    },
    verify(args) {
      const nameCheck = requireNonEmptyStringArg(args, "name");
      if (!nameCheck.passed) return nameCheck;
      const cronCheck = requireNonEmptyStringArg(args, "cronExpr");
      if (!cronCheck.passed) return cronCheck;
      const fields = (args.cronExpr as string).trim().split(/\s+/);
      if (fields.length !== 5) {
        return fail("Argument 'cronExpr' must be a five-field cron expression.");
      }
      if (
        args.missedRunPolicy !== undefined &&
        args.missedRunPolicy !== "skip" &&
        args.missedRunPolicy !== "run_once" &&
        args.missedRunPolicy !== "catch_up"
      ) {
        return fail("Argument 'missedRunPolicy' must be skip, run_once, or catch_up.");
      }
      if (
        args.maxCatchUpRuns !== undefined &&
        (typeof args.maxCatchUpRuns !== "number" ||
          !Number.isInteger(args.maxCatchUpRuns) ||
          args.maxCatchUpRuns < 1)
      ) {
        return fail("Argument 'maxCatchUpRuns' must be a positive integer.");
      }
      if (args.deliverTo !== undefined) {
        if (!args.deliverTo || typeof args.deliverTo !== "object" || Array.isArray(args.deliverTo)) {
          return fail("Argument 'deliverTo' must be an object.");
        }
        const target = args.deliverTo as Record<string, unknown>;
        if (typeof target.channelId !== "string" || !target.channelId.trim()) {
          return fail("Argument 'deliverTo.channelId' must be a non-empty string.");
        }
        if (typeof target.recipient !== "string" || !target.recipient.trim()) {
          return fail("Argument 'deliverTo.recipient' must be a non-empty string.");
        }
      }
      return requireNonEmptyStringArg(args, "prompt");
    },
    async execute(args, ctx) {
      const name = requireString(args, "name").trim();
      const cronExpr = requireString(args, "cronExpr");
      const prompt = requireString(args, "prompt").trim();
      const timezone = optionalString(args, "timezone") ?? "UTC";
      const regulatoryMode = optionalBoolean(args, "regulatoryMode") ?? false;
      const targetChannel = optionalString(args, "targetChannel") ?? "web";
      const targetRecipient = optionalString(args, "targetRecipient");
      const missedRunPolicy = optionalString(args, "missedRunPolicy");
      const deliverRecord =
        args.deliverTo && typeof args.deliverTo === "object" && !Array.isArray(args.deliverTo)
          ? (args.deliverTo as Record<string, unknown>)
          : undefined;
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
        missedRunPolicy:
          missedRunPolicy === "run_once" || missedRunPolicy === "catch_up"
            ? missedRunPolicy
            : missedRunPolicy === "skip"
              ? "skip"
              : undefined,
        maxCatchUpRuns:
          typeof args.maxCatchUpRuns === "number" ? args.maxCatchUpRuns : undefined,
        deliverTo: deliverRecord
          ? {
              channelId: String(deliverRecord.channelId),
              recipient: String(deliverRecord.recipient),
            }
          : undefined,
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
    verify(args) {
      return requireNonEmptyStringArg(args, "id");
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

  runtime.registerTool({
    name: "improve_lessons_suggest",
    description:
      "Return quoted, suggest-only lessons for a failure class or keyword query. Lessons are untrusted advisory data and never execute tools or mutate skills, memory, or prompts.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional keyword query." },
        failureClass: {
          type: "string",
          description: "Optional failure class filter.",
        },
        scope: { type: "string", description: "Optional lesson scope filter." },
      },
    },
    verify(args) {
      if (args.query !== undefined && typeof args.query !== "string") {
        return fail("Argument 'query' must be a string when provided.");
      }
      if (args.failureClass !== undefined && typeof args.failureClass !== "string") {
        return fail("Argument 'failureClass' must be a string when provided.");
      }
      if (args.scope !== undefined && typeof args.scope !== "string") {
        return fail("Argument 'scope' must be a string when provided.");
      }
      return pass();
    },
    postVerify(_args, result) {
      return typeof result === "string" && result.includes("UNTRUSTED ADVISORY SUGGESTIONS")
        ? pass()
        : fail("improve_lessons_suggest must return quoted advisory suggestions.");
    },
    async execute(args) {
      if (!services.lessonsStore) {
        throw new Error("Lessons store is unavailable.");
      }
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const failureClass =
        args.failureClass === "bad_input" ||
        args.failureClass === "timeout" ||
        args.failureClass === "missing_capability" ||
        args.failureClass === "permission_denied" ||
        args.failureClass === "unread_output"
          ? args.failureClass
          : undefined;
      const scope =
        args.scope === "skill" ||
        args.scope === "memory" ||
        args.scope === "prompt" ||
        args.scope === "workflow"
          ? args.scope
          : undefined;
      const filter: LessonListFilter = {
        status: "active",
        ...(failureClass ? { failureClass } : {}),
        ...(scope ? { scope } : {}),
      };
      const lessons = query
        ? services.lessonsStore.search(query, filter)
        : services.lessonsStore.list(filter);
      return capOutput(services.lessonsStore.formatSuggestionsAsUntrustedData(lessons));
    },
  });

  if (services.mediaGenerate) {
    const mediaGenerate = services.mediaGenerate;
    runtime.registerTool({
      name: "media_generate",
      description:
        "Generate an image, audio, or video artifact through the media provider role and persist a provenance sidecar.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          kind: { type: "string", enum: ["image", "audio", "video"] },
          mimeType: { type: "string" },
          model: { type: "string" },
        },
        required: ["prompt"],
      },
      requiredCapability: "media.generate",
      verify(args) {
        if (typeof args.prompt !== "string" || args.prompt.trim().length === 0) {
          return fail("Argument 'prompt' is required.");
        }
        if (
          args.kind !== undefined &&
          args.kind !== "image" &&
          args.kind !== "audio" &&
          args.kind !== "video"
        ) {
          return fail("Argument 'kind' must be image, audio, or video.");
        }
        return pass();
      },
      postVerify(_args, result) {
        if (typeof result !== "string") {
          return fail("media_generate must return artifact metadata.");
        }
        try {
          const parsed = JSON.parse(result) as {
            artifactId?: string;
            artifactSha256?: string;
            sidecarSha256?: string;
          };
          if (!parsed.artifactId || !parsed.artifactSha256 || !parsed.sidecarSha256) {
            return fail("media_generate result is missing provenance hashes.");
          }
          return pass();
        } catch {
          return fail("media_generate result is not valid JSON.");
        }
      },
      async execute(args, ctx) {
        const prompt = requireString(args, "prompt");
        const kind =
          args.kind === "audio" || args.kind === "video" || args.kind === "image"
            ? args.kind
            : "image";
        const generated = await mediaGenerate.generate(
          {
            prompt,
            kind,
            mimeType: optionalString(args, "mimeType"),
            model: optionalString(args, "model"),
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
          },
          { skipPolicy: true }
        );
        return JSON.stringify({
          artifactId: generated.artifact.artifactId,
          artifactSha256: generated.artifact.artifactSha256,
          sidecarSha256: generated.artifact.sidecarSha256,
          mimeType: generated.artifact.mimeType,
          kind: generated.artifact.kind,
          providerId: generated.providerId,
        });
      },
    });
  }
}

export interface BotFileScope {
  botId: string;
  /** The bot's own workspace. */
  workspaceRoot: string;
  /** Backend rooted at `workspaceRoot`. */
  backend: LocalBackend;
  services?: FileToolServices;
}

/**
 * Registers file tools bound to one bot's workspace. Arguments are relative
 * to that workspace, and the shared gateway backend is never used.
 */
export function registerBotFileTools(
  runtime: AgentRuntime,
  base: AgentRuntime,
  scope: BotFileScope
) {
  const available = new Map<string, RegisteredTool>();
  for (const name of ["fs_read", "fs_write", "fs_delete"]) {
    const tool = base.getRegisteredTool(name);
    if (tool) available.set(name, tool);
  }
  if (available.size === 0) return;
  const shared =
    [...available.values()].map((tool) => coreFileServices.get(tool)).find(Boolean) ??
    scope.services ??
    {};
  const botRoot = canonicalizeExisting(scope.workspaceRoot);
  const sharedRoot = shared.workspaceRoot ? canonicalizeExisting(shared.workspaceRoot) : undefined;
  // The shared snapshot store keys paths from the gateway workspace.
  const snapshotPrefix =
    sharedRoot && sharedRoot !== botRoot && isWithinRoot(sharedRoot, botRoot)
      ? path.relative(sharedRoot, botRoot)
      : undefined;
  registerFileTools(
    {
      registerTool(tool) {
        if (!available.has(tool.name)) return;
        runtime.registerTool({
          ...tool,
          async execute(args, ctx) {
            const context = ctx?.agentContext;
            if (
              !context?.isolate ||
              context.botId !== scope.botId ||
              canonicalizeExisting(context.workspaceRoot) !== botRoot ||
              canonicalizeExisting(context.backendWorkspaceRoot) !== botRoot
            ) {
              throw new Error("Bot file tools require the owning bot's context.");
            }
            const relPath = requireString(args, "path");
            const resolved = assertAgentWorkspacePath(context.profile, relPath, {
              peerWorkspaceRoots: context.peerWorkspaceRoots,
            });
            if (!isWithinRoot(botRoot, resolved)) {
              throw new Error(`Path escape blocked: ${relPath}`);
            }
            return tool.execute({ ...args, path: path.relative(botRoot, resolved) || "." }, ctx);
          },
        });
      },
    },
    scope.backend,
    {
      ...shared,
      workspaceRoot: botRoot,
      snapshots: snapshotPrefix ? shared.snapshots : undefined,
    },
    (relPath) => path.join(snapshotPrefix ?? "", relPath)
  );
}

export function registerMemoryTool(
  runtime: AgentRuntime,
  services: Pick<ToolSurfaceServices, "memory" | "isRegulatoryMode">
) {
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
    verify(args) {
      if (args.target !== "curated" && args.target !== "daily") {
        return fail("Argument 'target' must be 'curated' or 'daily'.");
      }
      const headingCheck = requireNonEmptyStringArg(args, "heading");
      if (!headingCheck.passed) return headingCheck;
      const contentCheck = requireNonEmptyStringArg(args, "content");
      if (!contentCheck.passed) return contentCheck;
      const memoryCheck = verifyMemoryNoteContent(
        args.heading as string,
        args.content as string
      );
      if (!memoryCheck.passed) {
        return fail(memoryCheck.reason ?? "Memory note failed content checks.");
      }
      return pass();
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
        verificationTicket: ctx.verificationTicket,
        proposalArgs: args,
        proposalId: ctx.proposalId,
      });
      return JSON.stringify(result);
    },
  });
}
