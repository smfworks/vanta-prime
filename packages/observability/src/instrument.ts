import type { SpanComponent, SpanStatus } from "./schema.js";

const INSTRUMENTED_METHODS = new Set([
  "agents.create",
  "agents.update",
  "agents.delete",
  "agents.routes.set",
  "agents.routes.resolve",
  "agents.send",
  "agents.messages.ack",
  "agents.capability.evaluate",
  "agents.workspace.assert",
  "agents.skill.assert",
  "agents.relay.evaluate",
  "agent.prompt",
  "chat.send",
  "agent.cancel",
  "index.keys.add",
  "index.keys.revoke",
  "index.verify",
  "skills.import",
  "skills.save",
  "workflows.run",
  "workflows.cancel",
  "channels.send",
  "channels.ingestInbound",
  "cron.create",
  "cron.delete",
  "cron.trigger",
  "plugins.install",
  "plugins.enable",
  "plugins.disable",
  "plugins.remove",
  "media.generate",
  "persistent.start",
  "persistent.pause",
  "persistent.resume",
  "persistent.stop",
  "improve.probe.run",
  "improve.promotions.promote",
  "improve.promotions.rollback",
]);

export function shouldInstrumentRpc(method: string): boolean {
  return INSTRUMENTED_METHODS.has(method);
}

export function componentForRpc(method: string): SpanComponent {
  if (method.startsWith("agents.send") || method.startsWith("agents.messages")) {
    return "agent-bus";
  }
  if (method.startsWith("agent.") || method === "chat.send") return "runtime";
  if (method.startsWith("workflows.")) return "workflow";
  if (method.startsWith("channels.")) return "channel";
  if (method.startsWith("cron.") || method.startsWith("scheduler.")) return "scheduler";
  if (method.startsWith("plugins.")) return "plugin";
  if (method.startsWith("verify.") || method.startsWith("regulatory.")) return "verifier";
  if (method.startsWith("improve.")) return "verifier";
  return "gateway";
}

export function statusForRpcError(code: number, message: string): SpanStatus {
  if (
    code === -32000 ||
    /DENIED|denied|LOCKDOWN|UNTRUSTED|REVOKED|INVALID_SIGNATURE/i.test(message)
  ) {
    return "denied";
  }
  return "error";
}

export function runIdFromRpcParams(
  method: string,
  params: Record<string, unknown>,
  fallback: string
): string {
  const candidates = [params.runId, params.sessionId, params.correlationId];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  if (method.startsWith("agents.") && typeof params.fromAgentId === "string") {
    return fallback;
  }
  return fallback;
}

export function agentIdFromRpcParams(
  params: Record<string, unknown>,
  origin: string
): string {
  const candidates = [params.agentId, params.fromAgentId, params.targetAgentId, origin];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return "operator";
}
