import fs from "node:fs/promises";
import path from "node:path";
import type { LocalBackend } from "@vanta-prime/backends";
import type { MemoryStore } from "@vanta-prime/memory";
import {
  CAPABILITY_KEYS,
  PolicyEngine,
  parseSettings,
  type PolicyEngine as PolicyEngineType,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  READ_ONLY_SPECIALIST_TOOL_SET,
  SlotQueue,
  intersectReadOnlyTools,
  wrapUntrustedSpecialistFindings,
  type ReadOnlySpecialistTool,
  type SpecialistTask,
} from "@vanta-prime/persistent";
import {
  AgentRuntime,
  registerSkillTools,
  type LlmProvider,
  type RegisteredTool,
  systemAgentContext,
} from "@vanta-prime/runtime";
import type { SkillRegistry } from "@vanta-prime/skills";
import { isProtectedControlPath, protectedControlPathReason } from "@vanta-prime/verify";

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "snapshots",
  "evidence",
  "dist",
]);

export interface SpecialistRunnerServices {
  workspaceRoot: string;
  parentPolicy: PolicyEngineType;
  localBackend: LocalBackend;
  memory: MemoryStore;
  skills: SkillRegistry;
  getProvider: () => LlmProvider;
  getModel: () => string;
}

export interface SpecialistRunResult {
  role: string;
  status: "completed" | "aborted" | "failed";
  summary: string;
  tokens: number;
  allowedTools: ReadOnlySpecialistTool[];
}

export function narrowSettingsToReadOnly(
  settings: VantaSecuritySettings
): VantaSecuritySettings {
  const capabilities: Record<string, unknown> = {};
  for (const key of CAPABILITY_KEYS) {
    const current = settings.capabilities[key];
    capabilities[key] = {
      enabled: key === "filesystem.readWorkspace" ? current.enabled : false,
      approval: current.approval,
    };
  }
  return parseSettings(
    {
      ...settings,
      capabilities,
    },
    settings.workspaceRoot
  );
}

export function createReadOnlySpecialistPolicy(
  parent: PolicyEngineType
): PolicyEngine {
  const child = new PolicyEngine(narrowSettingsToReadOnly(parent.getSettings()), {
    audit: parent.getAuditLog(),
  });
  child.registerHook({
    id: "specialist-readonly",
    priority: 1,
    async beforeToolCall(ctx) {
      if (!READ_ONLY_SPECIALIST_TOOL_SET.has(ctx.toolName)) {
        return {
          action: "block",
          code: "SPECIALIST_READ_ONLY",
          reason: `Specialist tool '${ctx.toolName}' is outside the read-only allowlist.`,
          severity: "critical",
        };
      }
      return { action: "allow" };
    },
  });
  return child;
}

function confineWorkspacePath(workspaceRoot: string, relPath: string): string {
  if (!relPath || relPath.includes("\0") || path.isAbsolute(relPath)) {
    throw new Error("Path must be a workspace-relative path.");
  }
  const resolved = path.resolve(workspaceRoot, relPath);
  const root = path.resolve(workspaceRoot);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error("Path escapes the workspace root.");
  }
  return resolved;
}

async function listWorkspace(
  workspaceRoot: string,
  relPath: string
): Promise<string> {
  const target = confineWorkspacePath(workspaceRoot, relPath || ".");
  const entries = await fs.readdir(target, { withFileTypes: true });
  return JSON.stringify({
    path: relPath || ".",
    entries: entries
      .filter((entry) => !SKIP_DIR_NAMES.has(entry.name))
      .slice(0, 200)
      .map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? "dir" : "file",
      })),
  });
}

async function searchWorkspace(
  workspaceRoot: string,
  query: string,
  relPath: string
): Promise<string> {
  const needle = query.trim().toLowerCase();
  if (!needle) throw new Error("Argument 'query' must be a non-empty string.");
  const start = confineWorkspacePath(workspaceRoot, relPath || ".");
  const hits: Array<{ path: string; line: number; excerpt: string }> = [];

  async function walk(current: string): Promise<void> {
    if (hits.length >= 40) return;
    const stat = await fs.stat(current);
    if (stat.isDirectory()) {
      const entries = await fs.readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        if (SKIP_DIR_NAMES.has(entry.name) || entry.name.startsWith(".")) continue;
        await walk(path.join(current, entry.name));
        if (hits.length >= 40) return;
      }
      return;
    }
    if (!stat.isFile() || stat.size > 256_000) return;
    const rel = path.relative(workspaceRoot, current);
    if (isProtectedControlPath(rel)) return;
    let text = "";
    try {
      text = await fs.readFile(current, "utf8");
    } catch {
      return;
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (line.toLowerCase().includes(needle)) {
        hits.push({
          path: rel,
          line: i + 1,
          excerpt: line.slice(0, 200),
        });
        if (hits.length >= 40) return;
      }
    }
  }

  await walk(start);
  return JSON.stringify({ query, hits });
}

function registerReadOnlyTools(
  runtime: AgentRuntime,
  services: SpecialistRunnerServices,
  allowed: ReadonlySet<string>
): void {
  const maybeRegister = (tool: RegisteredTool): void => {
    if (allowed.has(tool.name)) runtime.registerTool(tool);
  };

  maybeRegister({
    name: "fs_read",
    description: "Read a UTF-8 text file inside the workspace.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    async execute(args) {
      const relPath = typeof args.path === "string" ? args.path : "";
      if (!relPath) throw new Error("Argument 'path' must be a non-empty string.");
      if (isProtectedControlPath(relPath)) {
        throw new Error(protectedControlPathReason(relPath));
      }
      return services.localBackend.readFile(relPath);
    },
  });

  maybeRegister({
    name: "fs_list",
    description: "List files in a workspace directory.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
    },
    async execute(args) {
      const relPath = typeof args.path === "string" ? args.path : ".";
      return listWorkspace(services.workspaceRoot, relPath);
    },
  });

  maybeRegister({
    name: "fs_search",
    description: "Search workspace text files for a query string.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        path: { type: "string" },
      },
      required: ["query"],
    },
    async execute(args) {
      const query = typeof args.query === "string" ? args.query : "";
      const relPath = typeof args.path === "string" ? args.path : ".";
      return searchWorkspace(services.workspaceRoot, query, relPath);
    },
  });

  maybeRegister({
    name: "memory_search",
    description: "Search session transcripts.",
    requiredCapability: "filesystem.readWorkspace",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number" },
      },
      required: ["query"],
    },
    async execute(args) {
      const query = typeof args.query === "string" ? args.query : "";
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.max(1, Math.min(20, Math.trunc(args.limit)))
          : 8;
      return JSON.stringify({ hits: services.memory.searchSessions(query, limit) });
    },
  });

  runtime.registerTool({
    name: "fs_write",
    description: "Write a workspace file. Specialists are read-only; policy blocks this.",
    requiredCapability: "filesystem.writeWorkspace",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
    async execute() {
      throw new Error("Specialists cannot write files.");
    },
  });

  runtime.registerTool({
    name: "shell_exec",
    description: "Run a shell command. Specialists are read-only; policy blocks this.",
    requiredCapability: "shell.localExec",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
    async execute() {
      throw new Error("Specialists cannot run shell commands.");
    },
  });

  if (
    allowed.has("skill_list") ||
    allowed.has("skill_load") ||
    allowed.has("skill_resource_read")
  ) {
    registerSkillTools(runtime, {
      skills: services.skills,
      policy: services.parentPolicy,
    });
    for (const name of ["skill_list", "skill_load", "skill_resource_read"]) {
      if (!allowed.has(name)) runtime.unregisterTool(name);
    }
  }
}

export async function runSpecialistTasks(input: {
  services: SpecialistRunnerServices;
  sessionId: string;
  parentAgentId: string;
  tasks: SpecialistTask[];
  slots: number;
  signal?: AbortSignal;
  deadlineAt?: number;
}): Promise<{ results: SpecialistRunResult[]; tokens: number; maxConcurrent: number }> {
  const queue = new SlotQueue({ slots: input.slots });
  const results: SpecialistRunResult[] = [];
  let tokens = 0;

  const jobs = input.tasks.map((task, index) =>
    queue.run(async () => {
      if (input.signal?.aborted) {
        const aborted: SpecialistRunResult = {
          role: task.role,
          status: "aborted",
          summary: "Specialist aborted.",
          tokens: 0,
          allowedTools: task.allowedTools,
        };
        results[index] = aborted;
        return aborted;
      }
      const allowed = new Set(intersectReadOnlyTools(task.allowedTools));
      const policy = createReadOnlySpecialistPolicy(input.services.parentPolicy);
      const runtime = new AgentRuntime({
        workspaceRoot: input.services.workspaceRoot,
        model: input.services.getModel(),
        provider: input.services.getProvider(),
        policy,
        maxToolIterations: 4,
        maxTokens: 512,
      });
      registerReadOnlyTools(runtime, input.services, allowed);
      const specialistSession = `${input.sessionId}:sp${index}`;
      try {
        const turn = await runtime.runTurn({
          sessionId: specialistSession,
          agentContext: systemAgentContext({
            agentId: `specialist:${task.role}`,
            workspaceRoot: input.services.workspaceRoot,
            settings: policy.getSettings(),
          }),
          userPrompt: [
            "You are a read-only specialist.",
            "Use only the tools provided. Do not write files, run shell commands, or mutate state.",
            "Return concise findings as JSON: {\"summary\": string, \"notes\": string[] }.",
            `Role: ${task.role}`,
            `Task: ${task.prompt}`,
          ].join("\n"),
          settings: policy.getSettings(),
          origin: `specialist:${task.role}`,
          signal: input.signal,
          deadlineAt: input.deadlineAt,
        });
        const used = turn.usage?.totalTokens ?? Math.max(1, Math.ceil((turn.output || "").length / 2));
        tokens += used;
        const aborted = Boolean(turn.cancelled || input.signal?.aborted);
        const result: SpecialistRunResult = {
          role: task.role,
          status: aborted ? "aborted" : "completed",
          summary: (turn.output || "").slice(0, 1_200),
          tokens: used,
          allowedTools: task.allowedTools,
        };
        results[index] = result;
        return result;
      } catch (err: unknown) {
        const aborted =
          input.signal?.aborted ||
          (err instanceof Error && err.name === "AbortError");
        const result: SpecialistRunResult = {
          role: task.role,
          status: aborted ? "aborted" : "failed",
          summary: aborted
            ? "Specialist aborted."
            : err instanceof Error
              ? err.message
              : "Specialist failed.",
          tokens: 0,
          allowedTools: task.allowedTools,
        };
        results[index] = result;
        return result;
      }
    }, input.signal)
  );

  try {
    await Promise.all(jobs);
  } catch (err: unknown) {
    if (!(err instanceof Error && err.name === "AbortError")) throw err;
    queue.abortQueued();
  }

  return {
    results: results.filter(Boolean),
    tokens,
    maxConcurrent: queue.maxConcurrent,
  };
}

export function formatSpecialistToolResult(results: SpecialistRunResult[]): string {
  return wrapUntrustedSpecialistFindings({
    specialists: results.map((result) => ({
      role: result.role,
      status: result.status,
      summary: result.summary,
      tokens: result.tokens,
      allowedTools: result.allowedTools,
    })),
  });
}
