import fs from "node:fs";
import path from "node:path";
import { AuditLog } from "./audit.js";
import { hostMatchesAllowlist } from "./network.js";
import {
  ALWAYS_APPROVAL_CAPABILITIES,
  CAPABILITY_KEYS,
  CAPABILITY_META,
  effectiveMode,
  isWorktreeControlPath,
  type CapabilityKey,
  type RiskTier,
  type VantaSecuritySettings,
} from "./settings.js";
import {
  channelIdFromOrigin,
  isChannelOrigin,
  type CallerOrigin,
} from "./origin.js";

export type PolicyDecision =
  | { action: "allow" }
  | { action: "block"; code: string; reason: string; severity: "warn" | "critical" }
  | { action: "require_approval"; summary: string; riskLevel: "medium" | "high" }
  | { action: "modify"; patchedArgs: Record<string, unknown>; note?: string };

export interface ToolCallContext {
  agentId: string;
  sessionId: string;
  toolName: string;
  requiredCapability?: CapabilityKey;
  requiredCapabilities?: CapabilityKey[];
  args: Record<string, unknown>;
  backend: "local" | "docker" | "ssh";
  regulatoryMode: boolean;
  /**
   * Caller origin for this turn. When set to `channel:<id>`, evaluate()
   * intersects required capabilities with that channel's allowedCapabilities.
   */
  origin?: CallerOrigin | string;
}

export interface ToolResultContext extends ToolCallContext {
  output: string;
}

export interface ToolPolicyHook {
  readonly id: string;
  /** Lower integer executes first. */
  readonly priority: number;
  beforeToolCall?(
    ctx: ToolCallContext,
    settings: VantaSecuritySettings
  ): Promise<PolicyDecision>;
  afterToolCall?(
    ctx: ToolResultContext,
    settings: VantaSecuritySettings
  ): Promise<{
    redactedOutput?: string;
    auditFlags?: string[];
    blocked?: boolean;
    reason?: string;
  }>;
}

export interface PolicyVerdict {
  action: "allow" | "block" | "require_approval";
  args: Record<string, unknown>;
  blockedBy?: {
    hookId: string;
    code: string;
    reason: string;
    severity: "warn" | "critical";
  };
  approval?: {
    hookId: string;
    capability?: CapabilityKey;
    summary: string;
    riskLevel: "medium" | "high";
  };
}

export type ChannelCapabilityResolver = (
  channelId: string
) => readonly CapabilityKey[] | undefined;

export interface PolicyEngineOptions {
  audit?: AuditLog;
  hookTimeoutMs?: number;
  /** Exact secret values (for example the gateway bearer token) to redact from tool output. */
  redactionSecrets?: readonly string[];
  /**
   * Returns the explicitly configured capability grant for a channel.
   * Missing channels default to an empty grant (deny-by-default).
   */
  resolveChannelCapabilities?: ChannelCapabilityResolver;
}

export const CHANNEL_CAPABILITY_DENIED = "CHANNEL_CAPABILITY_DENIED";

export interface PolicyEvaluateOptions {
  /**
   * When true, a require_approval decision is treated as allow because a
   * human already approved this call. Blocking hooks still run.
   */
  approvalSatisfied?: boolean;
}

/* ------------------------------------------------------------------ */
/* Glob + path confinement helpers                                      */
/* ------------------------------------------------------------------ */

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * Converts a glob pattern (supporting *, ** and ?) to a regex that matches
 * either a basename or a relative path suffix.
 */
export function globToRegExp(pattern: string): RegExp {
  let body = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        body += ".*";
        i++;
      } else {
        body += "[^/]*";
      }
    } else if (ch === "?") {
      body += "[^/]";
    } else if (ch === "/") {
      body += "/";
    } else {
      body += escapeRegexChar(ch);
    }
  }
  return new RegExp(`(?:^|/)${body}$`);
}

function splitPathSegments(target: string): string[] {
  return target.split(/[\\/]+/).filter((segment) => segment.length > 0);
}

function stripWindowsExtendedPrefix(p: string): string {
  if (process.platform === "win32" && p.startsWith("\\\\?\\")) {
    return p.slice(4);
  }
  return p;
}

/**
 * Resolves every existing symlink in a path, including dangling symlinks whose
 * targets do not exist yet. `fs.realpathSync` throws on a dangling link, so a
 * component-wise walk is required to keep writes from escaping through one.
 */
export function resolveRealPath(target: string, maxSymlinks = 40): string {
  const absolute = path.isAbsolute(target) ? target : path.resolve(target);
  const root = path.parse(absolute).root;
  let resolved = root;
  const pending = splitPathSegments(absolute.slice(root.length));
  let followed = 0;

  while (pending.length > 0) {
    const segment = pending.shift()!;
    if (segment === ".") continue;
    if (segment === "..") {
      resolved = path.dirname(resolved);
      continue;
    }

    const next = path.join(resolved, segment);
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(next);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      resolved = next;
      continue;
    }

    if (stats.isSymbolicLink()) {
      followed += 1;
      if (followed > maxSymlinks) {
        throw new Error("Too many levels of symbolic links while resolving path");
      }
      const linkTarget = stripWindowsExtendedPrefix(fs.readlinkSync(next));
      if (path.isAbsolute(linkTarget)) {
        resolved = path.parse(linkTarget).root;
        pending.unshift(...splitPathSegments(linkTarget.slice(resolved.length)));
      } else {
        pending.unshift(...splitPathSegments(linkTarget));
      }
    } else if (process.platform === "win32") {
      // Canonicalize 8.3 short paths (e.g. RUNNER~1) to long names on Windows.
      try {
        resolved = stripWindowsExtendedPrefix(fs.realpathSync(next));
      } catch {
        resolved = next;
      }
    } else {
      resolved = next;
    }
  }

  return resolved;
}

function workspaceRootReal(workspaceRoot: string): string {
  return resolveRealPath(path.resolve(workspaceRoot));
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export type ConfinementResult =
  | { ok: true; resolved: string }
  | { ok: false; code: string; reason: string };

export function confineToWorkspace(
  workspaceRoot: string,
  targetPath: string,
  blockedPatterns: readonly string[]
): ConfinementResult {
  const root = workspaceRootReal(workspaceRoot);
  const candidate = path.isAbsolute(targetPath)
    ? targetPath
    : `${root}${path.sep}${targetPath}`;
  let resolved: string;
  try {
    resolved = resolveRealPath(candidate);
  } catch (err: unknown) {
    return {
      ok: false,
      code: "PATH_RESOLUTION_FAILED",
      reason: err instanceof Error ? err.message : "Unable to resolve path",
    };
  }

  if (!isWithinRoot(root, resolved)) {
    return {
      ok: false,
      code: "PATH_TRAVERSAL_BLOCKED",
      reason: `Access denied outside workspace root: '${targetPath}'.`,
    };
  }

  const relPosix = resolved
    .slice(root.length)
    .replaceAll(path.sep, "/")
    .replace(/^\/+/, "");
  const requiredPatterns = [
    ".gateway-token",
    "snapshots",
    "snapshots/**",
    "evidence",
    "evidence/**",
    ".vanta/artifacts",
    ".vanta/artifacts/**",
  ];
  const effectivePatterns = [
    ...blockedPatterns,
    ...requiredPatterns.filter((pattern) => !blockedPatterns.includes(pattern)),
  ];
  if (isWorktreeControlPath(relPosix) || isWorktreeControlPath(resolved)) {
    return {
      ok: false,
      code: "SENSITIVE_FILE_BLOCKED",
      reason: `Access to protected control path '${relPosix || targetPath}' is blocked by policy.`,
    };
  }
  for (const pattern of effectivePatterns) {
    if (globToRegExp(pattern).test(relPosix) || globToRegExp(pattern).test(resolved)) {
      return {
        ok: false,
        code: "SENSITIVE_FILE_BLOCKED",
        reason: `Access to sensitive credential path '${relPosix || targetPath}' is blocked by policy.`,
      };
    }
  }

  return { ok: true, resolved };
}

/* ------------------------------------------------------------------ */
/* Built-in hooks                                                       */
/* ------------------------------------------------------------------ */

/**
 * Hook 1 (priority 0): enforces default-OFF capability selectors and turns
 * enabled capabilities with mode "ask" into human-in-the-loop approvals.
 */
export const capabilityGateHook: ToolPolicyHook = {
  id: "builtin.capability-gate",
  priority: 0,
  async beforeToolCall(ctx, settings) {
    const capabilities = ctx.requiredCapabilities?.length
      ? ctx.requiredCapabilities
      : ctx.requiredCapability
        ? [ctx.requiredCapability]
        : [];
    if (capabilities.length === 0) return { action: "allow" };

    for (const capability of capabilities) {
      const mode = effectiveMode(settings, capability);
      if (mode === "deny") {
        return {
          action: "block",
          code: "CAPABILITY_DISABLED",
          severity: "warn",
          reason: `Capability '${capability}' is OFF by default. Enable it in Security Settings to run '${ctx.toolName}'.`,
        };
      }
    }

    const askCapabilities = capabilities.filter((capability) => {
      const mode = effectiveMode(settings, capability);
      if (mode === "deny") return false;
      if (ALWAYS_APPROVAL_CAPABILITIES.includes(capability)) return true;
      return mode === "ask";
    });
    if (askCapabilities.length > 0) {
      const riskLevel: "medium" | "high" = askCapabilities.some(
        (capability) => CAPABILITY_META[capability].risk === "high"
      )
        ? "high"
        : "medium";
      const labels = askCapabilities
        .map((capability) => `${capability} — ${CAPABILITY_META[capability].label}`)
        .join("; ");
      return {
        action: "require_approval",
        summary: `Approve '${ctx.toolName}' (${labels})`,
        riskLevel,
      };
    }

    return { action: "allow" };
  },
};

const PATH_ARG_KEYS = ["path", "cwd", "file", "targetPath"] as const;

/**
 * Hook 2 (priority 10): resolves symlinks and confines all path-like tool
 * arguments to the active workspace root. Blocks traversal and credential
 * files (.env, *.pem, id_rsa, .ssh/*, cloud credential files).
 */
export const workspaceConfinementHook: ToolPolicyHook = {
  id: "builtin.workspace-confinement",
  priority: 10,
  async beforeToolCall(ctx, settings) {
    for (const key of PATH_ARG_KEYS) {
      const raw = ctx.args[key];
      if (typeof raw !== "string" || raw.length === 0) continue;

      const result = confineToWorkspace(
        settings.workspaceRoot,
        raw,
        settings.blockedPathPatterns
      );
      if (!result.ok) {
        return {
          action: "block",
          code: result.code,
          severity: result.code === "SENSITIVE_FILE_BLOCKED" ? "critical" : "warn",
          reason: result.reason,
        };
      }
    }
    return { action: "allow" };
  },
};

const NETWORK_TOOLS = new Set(["http_request", "web_fetch", "browser_navigate"]);
const BROWSER_TOOLS = new Set([
  "browser_navigate",
  "browser_click",
  "browser_type",
  "browser_page_text",
  "browser_screenshot",
]);

/**
 * Hook 3 (priority 15): when an allowlist is configured, outbound HTTP tool
 * calls must target an allowlisted host.
 */
export const networkAllowlistHook: ToolPolicyHook = {
  id: "builtin.network-allowlist",
  priority: 15,
  async beforeToolCall(ctx, settings) {
    const isBrowserTool = BROWSER_TOOLS.has(ctx.toolName);
    if (!NETWORK_TOOLS.has(ctx.toolName) && !isBrowserTool) return { action: "allow" };
    const allowlist = settings.network.allowlist;
    if (isBrowserTool && allowlist.length === 0) {
      return {
        action: "block",
        code: "NETWORK_ALLOWLIST_REQUIRED",
        severity: "warn",
        reason: "Browser automation requires a non-empty outbound domain allowlist.",
      };
    }
    if (allowlist.length === 0) return { action: "allow" };

    const rawUrl = typeof ctx.args.url === "string" ? ctx.args.url : "";
    if (!rawUrl) {
      if (ctx.toolName !== "browser_navigate") return { action: "allow" };
      return {
        action: "block",
        code: "URL_REQUIRED",
        severity: "warn",
        reason: `Tool '${ctx.toolName}' requires a 'url' argument.`,
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return {
        action: "block",
        code: "INVALID_URL",
        severity: "warn",
        reason: `Unable to parse URL '${scrubSecrets(rawUrl)}'.`,
      };
    }

    if (isBrowserTool) {
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return {
          action: "block",
          code: "UNSUPPORTED_URL_SCHEME",
          severity: "warn",
          reason: "Browser automation supports only http and https URLs.",
        };
      }
      if (parsed.username || parsed.password) {
        return {
          action: "block",
          code: "URL_CREDENTIALS_BLOCKED",
          severity: "warn",
          reason: "Browser URLs must not contain embedded credentials.",
        };
      }
    }

    const host = parsed.hostname;
    if (!hostMatchesAllowlist(host, allowlist)) {
      return {
        action: "block",
        code: "DOMAIN_NOT_ALLOWLISTED",
        severity: "warn",
        reason: `Host '${scrubSecrets(host)}' is not in the outbound domain allowlist.`,
      };
    }
    return { action: "allow" };
  },
};

const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED PRIVATE KEY]",
  },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[REDACTED]" },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED]" },
  { pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g, replacement: "[REDACTED]" },
  { pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g, replacement: "[REDACTED]" },
  { pattern: /\bxai-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED]" },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: "[REDACTED]" },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b/g, replacement: "[REDACTED]" },
  { pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, replacement: "[REDACTED]" },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, replacement: "Bearer [REDACTED]" },
  {
    pattern:
      /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|token)\b\s*[:=]\s*["']?)([A-Za-z0-9_\-./+]{8,})(["']?)/gi,
    replacement: "$1[REDACTED]$3",
  },
];

export function scrubSecrets(text: string): string {
  let out = text;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Hook 4 (priority 20): scrubs API keys, tokens and private key blocks from
 * tool output before it reaches the LLM context or audit trail.
 */
export const secretRedactionHook: ToolPolicyHook = {
  id: "builtin.secret-redaction",
  priority: 20,
  async afterToolCall(ctx) {
    const redacted = scrubSecrets(ctx.output);
    return {
      redactedOutput: redacted,
      auditFlags: redacted === ctx.output ? [] : ["secrets_redacted"],
    };
  },
};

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

const SHELL_TOOLS = new Set(["shell_exec", "shell.localExec"]);

/**
 * Hook 5 (priority 30): blocks destructive shell patterns even when
 * shell.localExec is enabled by the operator.
 */
export const destructiveCommandHook: ToolPolicyHook = {
  id: "builtin.destructive-shell",
  priority: 30,
  async beforeToolCall(ctx) {
    if (!SHELL_TOOLS.has(ctx.toolName)) return { action: "allow" };
    const cmd = typeof ctx.args.command === "string" ? ctx.args.command : "";
    for (const { pattern, label } of DESTRUCTIVE_SHELL_PATTERNS) {
      if (pattern.test(cmd)) {
        return {
          action: "block",
          code: "DESTRUCTIVE_COMMAND_BLOCKED",
          severity: "critical",
          reason: `Shell command matched blocked safety pattern (${label}).`,
        };
      }
    }
    return { action: "allow" };
  },
};

/* ------------------------------------------------------------------ */
/* Policy engine                                                        */
/* ------------------------------------------------------------------ */

class HookTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HookTimeoutError(`Hook timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

/**
 * Deterministic, fail-closed middleware pipeline. Every tool invocation —
 * primary agent, subagent, cron job or ACP client — passes through here
 * before reaching an execution backend.
 */
export class PolicyEngine {
  private hooks: ToolPolicyHook[] = [];
  private settings: VantaSecuritySettings;
  private readonly audit: AuditLog;
  private readonly hookTimeoutMs: number;
  private readonly redactionSecrets: string[];
  private resolveChannelCapabilities?: ChannelCapabilityResolver;

  constructor(settings: VantaSecuritySettings, options: PolicyEngineOptions = {}) {
    this.settings = settings;
    this.audit = options.audit ?? new AuditLog(":memory:");
    this.hookTimeoutMs = options.hookTimeoutMs ?? 1000;
    this.redactionSecrets = (options.redactionSecrets ?? []).filter(
      (secret) => typeof secret === "string" && secret.length >= 8
    );
    this.resolveChannelCapabilities = options.resolveChannelCapabilities;
    this.registerHook(capabilityGateHook);
    this.registerHook(workspaceConfinementHook);
    this.registerHook(networkAllowlistHook);
    this.registerHook(secretRedactionHook);
    this.registerHook(destructiveCommandHook);
  }

  registerHook(hook: ToolPolicyHook): void {
    this.hooks = this.hooks.filter((existing) => existing.id !== hook.id);
    this.hooks.push(hook);
    this.hooks.sort((a, b) => a.priority - b.priority);
  }

  unregisterHook(hookId: string): void {
    this.hooks = this.hooks.filter((hook) => hook.id !== hookId);
  }

  listHooks(): ToolPolicyHook[] {
    return [...this.hooks];
  }

  updateSettings(next: VantaSecuritySettings): void {
    this.settings = next;
  }

  addRedactionSecrets(secrets: readonly string[]): void {
    for (const secret of secrets) {
      if (typeof secret === "string" && secret.length >= 8 && !this.redactionSecrets.includes(secret)) {
        this.redactionSecrets.push(secret);
      }
    }
  }

  getSettings(): VantaSecuritySettings {
    return this.settings;
  }

  getAuditLog(): AuditLog {
    return this.audit;
  }

  setChannelCapabilityResolver(resolver: ChannelCapabilityResolver | undefined): void {
    this.resolveChannelCapabilities = resolver;
  }

  private requiredCapabilitiesOf(ctx: ToolCallContext): CapabilityKey[] {
    if (ctx.requiredCapabilities?.length) return [...ctx.requiredCapabilities];
    if (ctx.requiredCapability) return [ctx.requiredCapability];
    return [];
  }

  private enforceChannelCapabilityIsolation(
    ctx: ToolCallContext
  ): PolicyVerdict | undefined {
    const origin = ctx.origin;
    if (!isChannelOrigin(origin)) return undefined;
    const required = this.requiredCapabilitiesOf(ctx);
    if (required.length === 0) return undefined;

    const channelId = channelIdFromOrigin(origin);
    const allowed = new Set(this.channelAllowedCapabilities(channelId));
    for (const capability of required) {
      if (allowed.has(capability)) continue;
      const reason = `Origin '${origin}' is not granted capability '${capability}'. Channel grants default to empty and never inherit global operator allow.`;
      this.audit.append({
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        toolName: ctx.toolName,
        hookId: "builtin.channel-capability",
        outcome: "block",
        code: CHANNEL_CAPABILITY_DENIED,
        reason,
      });
      return {
        action: "block",
        args: { ...ctx.args },
        blockedBy: {
          hookId: "builtin.channel-capability",
          code: CHANNEL_CAPABILITY_DENIED,
          reason,
          severity: "critical",
        },
      };
    }
    return undefined;
  }

  /**
   * Effective grant for a channel origin: empty unless the channel explicitly
   * listed the capability. Global operator `allow` never widens this set.
   */
  channelAllowedCapabilities(channelId: string): CapabilityKey[] {
    const granted = this.resolveChannelCapabilities?.(channelId);
    if (!granted) return [];
    return granted.filter((key): key is CapabilityKey =>
      (CAPABILITY_KEYS as readonly string[]).includes(key)
    );
  }

  async evaluate(
    ctx: ToolCallContext,
    options: PolicyEvaluateOptions = {}
  ): Promise<PolicyVerdict> {
    const channelBlock = this.enforceChannelCapabilityIsolation(ctx);
    if (channelBlock) return channelBlock;

    let currentArgs = { ...ctx.args };
    let pendingApproval:
      | {
          hookId: string;
          summary: string;
          riskLevel: "medium" | "high";
        }
      | undefined;

    for (const hook of this.hooks) {
      if (!hook.beforeToolCall) continue;
      const hookCtx: ToolCallContext = { ...ctx, args: currentArgs };
      let decision: PolicyDecision;
      try {
        decision = await withTimeout(
          hook.beforeToolCall(hookCtx, this.settings),
          this.hookTimeoutMs
        );
      } catch (err: unknown) {
        const timedOut = err instanceof HookTimeoutError;
        const code = timedOut
          ? "HOOK_TIMEOUT_FAIL_CLOSED"
          : "HOOK_EXCEPTION_FAIL_CLOSED";
        const reason = err instanceof Error ? err.message : "Unknown hook error";
        this.audit.append({
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          toolName: ctx.toolName,
          hookId: hook.id,
          outcome: "block",
          code,
          reason,
        });
        return {
          action: "block",
          args: currentArgs,
          blockedBy: {
            hookId: hook.id,
            code,
            reason: `${timedOut ? "Policy hook timed out" : "Policy hook failed closed"}: ${reason}`,
            severity: "critical",
          },
        };
      }

      if (decision.action === "block") {
        this.audit.append({
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          toolName: ctx.toolName,
          hookId: hook.id,
          outcome: "block",
          code: decision.code,
          reason: decision.reason,
        });
        return {
          action: "block",
          args: currentArgs,
          blockedBy: {
            hookId: hook.id,
            code: decision.code,
            reason: decision.reason,
            severity: decision.severity,
          },
        };
      }

      if (decision.action === "require_approval") {
        if (options.approvalSatisfied) {
          continue;
        }
        if (!pendingApproval) {
          pendingApproval = {
            hookId: hook.id,
            summary: decision.summary,
            riskLevel: decision.riskLevel,
          };
          this.audit.append({
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
            toolName: ctx.toolName,
            hookId: hook.id,
            outcome: "require_approval",
            code: "APPROVAL_REQUIRED",
            reason: decision.summary,
          });
        } else if (decision.riskLevel === "high") {
          pendingApproval = {
            ...pendingApproval,
            riskLevel: "high",
          };
        }
        continue;
      }

      if (decision.action === "modify") {
        currentArgs = decision.patchedArgs;
        this.audit.append({
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          toolName: ctx.toolName,
          hookId: hook.id,
          outcome: "modify",
          code: "ARGS_MODIFIED",
          reason: decision.note,
        });
      }
    }

    if (pendingApproval) {
      return {
        action: "require_approval",
        args: currentArgs,
        approval: {
          hookId: pendingApproval.hookId,
          capability: ctx.requiredCapability ?? ctx.requiredCapabilities?.[0],
          summary: pendingApproval.summary,
          riskLevel: pendingApproval.riskLevel,
        },
      };
    }

    this.audit.append({
      sessionId: ctx.sessionId,
      agentId: ctx.agentId,
      toolName: ctx.toolName,
      hookId: "pipeline",
      outcome: "allow",
    });

    return { action: "allow", args: currentArgs };
  }

  /**
   * Runs afterToolCall hooks. Fail-closed: if a redaction hook fails, raw
   * output is withheld rather than returned unscrubbed.
   */
  async redactOutput(
    ctx: ToolCallContext,
    output: string
  ): Promise<{ output: string; auditFlags: string[] }> {
    let current = output;
    const flags: string[] = [];
    for (const hook of this.hooks) {
      if (!hook.afterToolCall) continue;
      try {
        const result = await withTimeout(
          hook.afterToolCall({ ...ctx, output: current }, this.settings),
          this.hookTimeoutMs
        );
        if (result.blocked) {
          this.audit.append({
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
            toolName: ctx.toolName,
            hookId: hook.id,
            outcome: "block",
            code: "PLUGIN_OUTPUT_BLOCKED",
            reason: result.reason ?? "Policy hook blocked tool output.",
          });
          return {
            output: "[output withheld: policy hook blocked]",
            auditFlags: [...flags, "output_blocked"],
          };
        }
        if (typeof result.redactedOutput === "string") {
          current = result.redactedOutput;
        }
        if (result.auditFlags?.length) flags.push(...result.auditFlags);
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : "Unknown hook error";
        this.audit.append({
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          toolName: ctx.toolName,
          hookId: hook.id,
          outcome: "block",
          code: "HOOK_EXCEPTION_FAIL_CLOSED",
          reason,
        });
        return {
          output: "[output withheld: redaction hook failed closed]",
          auditFlags: [...flags, "redaction_failed_closed"],
        };
      }
    }

    for (const secret of this.redactionSecrets) {
      if (current.includes(secret)) {
        current = current.split(secret).join("[REDACTED]");
        if (!flags.includes("secrets_redacted")) flags.push("secrets_redacted");
      }
    }

    return { output: current, auditFlags: flags };
  }

  close(): void {
    this.audit.close();
  }
}
