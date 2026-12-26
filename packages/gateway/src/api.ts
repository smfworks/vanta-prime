import type { CallerOrigin } from "@vanta-prime/policy";
import { VANTA_PLUGIN_API_VERSION } from "@vanta-prime/plugins";
import { SKILL_SCHEMA_VERSION } from "@vanta-prime/skills";

/** Frozen gateway JSON-RPC contract version for the 1.0 API. */
export const RPC_API_VERSION = "1.0";

/** Plugin SDK version advertised by `system.version` / `gateway.apiVersion`. */
export const PLUGIN_SDK_API_VERSION = VANTA_PLUGIN_API_VERSION;

/**
 * Frozen v1 RPC method catalog. Additive methods may be appended in later
 * 1.x releases; existing names and their fail-closed semantics stay stable.
 */
export const FROZEN_RPC_METHODS_V1 = [
  "ping",
  "health",
  "system.status",
  "system.version",
  "gateway.apiVersion",
  "settings.get",
  "settings.setCapability",
  "settings.update",
  "policy.capabilities",
  "policy.posturePresets",
  "policy.testToolCall",
  "providers.list",
  "providers.roles",
  "providers.health",
  "providers.test",
  "regulatory.verify",
  "audit.tail",
  "audit.query",
  "audit.verify",
  "verify.classifyFailure",
  "evidence.list",
  "evidence.get",
  "evidence.verify",
  "artifacts.list",
  "artifacts.get",
  "artifacts.verify",
  "media.generate",
  "agents.list",
  "agents.get",
  "agents.create",
  "agents.update",
  "agents.delete",
  "agents.routes.list",
  "agents.routes.set",
  "agents.routes.resolve",
  "agents.send",
  "agents.messages.list",
  "agents.messages.get",
  "agents.messages.ack",
  "agents.capability.evaluate",
  "agents.workspace.assert",
  "agents.skill.assert",
  "agents.relay.evaluate",
  "channels.list",
  "channels.get",
  "channels.send",
  "channels.ingestInbound",
  "channels.receipts",
  "improve.lessons.list",
  "improve.lessons.get",
  "improve.lessons.search",
  "improve.lessons.record",
  "improve.lessons.archive",
  "improve.probe.run",
  "improve.probe.list",
  "improve.probe.status",
  "improve.probe.kill",
  "improve.probe.killAll",
  "improve.candidates.propose",
  "improve.candidates.retry",
  "improve.candidates.probe",
  "improve.candidates.list",
  "improve.candidates.get",
  "improve.candidates.reject",
  "improve.promotions.promote",
  "improve.promotions.recordOutcome",
  "improve.promotions.rollback",
  "improve.promotions.noChange",
  "improve.promotions.list",
  "improve.promotions.get",
  "integrity.status",
  "integrity.check",
  "snapshot.list",
  "snapshot.restore",
  "approval.list",
  "approval.respond",
  "agent.prompt",
  "persistent.start",
  "persistent.status",
  "persistent.list",
  "persistent.pause",
  "persistent.resume",
  "persistent.stop",
  "persistent.checkpoints",
  "persistent.rollback",
  "workflows.discover",
  "workflows.validate",
  "workflows.run",
  "workflows.status",
  "workflows.listRuns",
  "workflows.cancel",
  "vcs.worktree.create",
  "vcs.worktree.list",
  "vcs.worktree.diff",
  "vcs.worktree.commit",
  "vcs.worktree.remove",
  "vcs.remotePush",
  "chat.send",
  "agent.cancel",
  "skills.list",
  "skills.imported",
  "skills.get",
  "skills.validate",
  "skills.save",
  "skills.import",
  "skill_write",
  "index.keys.list",
  "index.keys.add",
  "index.keys.revoke",
  "index.verify",
  "observability.timeline.list",
  "observability.timeline.getRun",
  "observability.usage.record",
  "observability.usage.summary",
  "plugins.list",
  "plugins.get",
  "plugins.validate",
  "plugins.install",
  "plugins.enable",
  "plugins.disable",
  "plugins.remove",
  "plugins.health",
  "plugins.extensions",
  "plugins.providers.list",
  "plugins.ui.list",
  "plugins.ui.get",
  "plugins.ui.message",
  "sources.list",
  "sources.ingest",
  "sources.remove",
  "memory.search",
  "sessions.list",
  "sessions.get",
  "sessions.search",
  "cron.list",
  "cron.create",
  "cron.delete",
  "cron.setEnabled",
  "cron.trigger",
  "scheduler.history",
  "scheduler.receipts",
  "scheduler.missed",
  "subagent.list",
  "subagent.status",
  "subagent.spawn",
  "subagent.kill",
  "subagent.killAll",
  "audit.migrateAnchor",
] as const;

export type FrozenRpcMethodV1 = (typeof FROZEN_RPC_METHODS_V1)[number];

export interface GatewayApiVersionInfo {
  rpcVersion: typeof RPC_API_VERSION;
  pluginSdkVersion: string;
  skillSchemaVersion: string;
  methods: readonly string[];
}

export function gatewayApiVersionInfo(): GatewayApiVersionInfo {
  return {
    rpcVersion: RPC_API_VERSION,
    pluginSdkVersion: PLUGIN_SDK_API_VERSION,
    skillSchemaVersion: SKILL_SCHEMA_VERSION,
    methods: [...FROZEN_RPC_METHODS_V1],
  };
}

const BLOCKED_PARAM_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sanitizeRpcValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRpcValue(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (BLOCKED_PARAM_KEYS.has(key)) continue;
    out[key] = sanitizeRpcValue(nested);
  }
  return out;
}

/**
 * Copy JSON-RPC params into a null-prototype object and drop prototype keys
 * at every nested object and array depth.
 */
export function sanitizeRpcParams(value: unknown): Record<string, unknown> {
  const sanitized = sanitizeRpcValue(value);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return Object.create(null) as Record<string, unknown>;
  }
  return sanitized as Record<string, unknown>;
}

export function lookupRpcHandler<T>(
  handlers: Record<string, T>,
  method: string
): T | undefined {
  if (!Object.hasOwn(handlers, method)) return undefined;
  const handler = handlers[method];
  return typeof handler === "function" ? handler : undefined;
}

export function rpcAccessError(origin: CallerOrigin, method: string): string | undefined {
  // Only these handlers authenticate the sender against the ticket binding.
  if (origin === "agent" && method !== "agents.send" && method !== "agents.messages.ack") {
    return "Method unavailable to agent-scoped tickets.";
  }
  if (origin !== "operator" && method === "audit.migrateAnchor") {
    return "Audit migration is operator-only.";
  }
  if (origin !== "operator" && (method === "settings.setCapability" || method === "settings.update")) {
    return "Settings changes are operator-only.";
  }
  return undefined;
}
