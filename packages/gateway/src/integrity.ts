import type { AuditLog } from "@vanta-prime/policy";
import type { ValidatedSourceRegistry } from "@vanta-prime/sources";

export const INTEGRITY_LOCKDOWN_CODE = "INTEGRITY_LOCKDOWN";
export const DEFAULT_INTEGRITY_CHECK_INTERVAL_MS = 30_000;

export interface IntegrityLockdownState {
  active: boolean;
  reason: string;
  detectedAt: string;
  auditBrokenAtId?: number;
  badSourceIds?: string[];
}

export interface IntegrityCheckResult {
  ok: boolean;
  lockdown: IntegrityLockdownState;
  auditChainValid: boolean;
  sourcesValid: boolean;
  brokenAtId: number | null;
  badSourceIds: string[];
}

export interface IntegrityCheckInput {
  audit: AuditLog;
  registry?: ValidatedSourceRegistry;
}

const INACTIVE_LOCKDOWN: IntegrityLockdownState = {
  active: false,
  reason: "",
  detectedAt: "",
};

export function inactiveLockdown(): IntegrityLockdownState {
  return { ...INACTIVE_LOCKDOWN };
}

export function runIntegrityChecks(input: IntegrityCheckInput): IntegrityCheckResult {
  const chain = input.audit.verifyChain();
  const sources = input.registry
    ? input.registry.verifyIntegrity()
    : { ok: true, badSourceIds: [] as string[] };
  const auditChainValid = chain.ok;
  const sourcesValid = sources.ok;
  const brokenAtId = chain.ok ? null : (chain.brokenAt ?? null);
  const badSourceIds = sources.ok ? [] : [...sources.badSourceIds];
  const ok = auditChainValid && sourcesValid;

  if (ok) {
    return {
      ok: true,
      lockdown: inactiveLockdown(),
      auditChainValid,
      sourcesValid,
      brokenAtId,
      badSourceIds,
    };
  }

  const reasons: string[] = [];
  if (!auditChainValid) {
    reasons.push(
      brokenAtId !== null
        ? `Audit chain verification failed at row ${brokenAtId}`
        : "Audit chain verification failed"
    );
  }
  if (!sourcesValid) {
    reasons.push(
      badSourceIds.length > 0
        ? `Validated source integrity failed for ${badSourceIds.join(", ")}`
        : "Validated source integrity failed"
    );
  }

  return {
    ok: false,
    lockdown: {
      active: true,
      reason: reasons.join("; "),
      detectedAt: new Date().toISOString(),
      ...(brokenAtId !== null ? { auditBrokenAtId: brokenAtId } : {}),
      ...(badSourceIds.length > 0 ? { badSourceIds } : {}),
    },
    auditChainValid,
    sourcesValid,
    brokenAtId,
    badSourceIds,
  };
}

export function integrityLockdownMessage(lockdown: IntegrityLockdownState): string {
  const details = [
    lockdown.reason || "Integrity verification failed",
    lockdown.auditBrokenAtId !== undefined
      ? `auditBrokenAtId=${lockdown.auditBrokenAtId}`
      : null,
    lockdown.badSourceIds && lockdown.badSourceIds.length > 0
      ? `badSourceIds=${lockdown.badSourceIds.join(",")}`
      : null,
  ].filter((part): part is string => Boolean(part));
  return `${INTEGRITY_LOCKDOWN_CODE}: ${details.join("; ")}`;
}

export const FORENSIC_RPC_METHODS = new Set([
  "ping",
  "health",
  "system.status",
  "settings.get",
  "providers.list",
  "providers.roles",
  "providers.health",
  "policy.capabilities",
  "policy.testToolCall",
  "regulatory.verify",
  "audit.tail",
  "audit.query",
  "audit.verify",
  "audit.migrateAnchor",
  "verify.classifyFailure",
  "evidence.list",
  "evidence.get",
  "evidence.verify",
  "artifacts.list",
  "artifacts.get",
  "artifacts.verify",
  "channels.list",
  "channels.get",
  "channels.receipts",
  "agents.list",
  "agents.get",
  "agents.routes.list",
  "agents.routes.resolve",
  "agents.messages.list",
  "agents.messages.get",
  "index.keys.list",
  "skills.imported",
  "observability.timeline.list",
  "observability.timeline.getRun",
  "observability.usage.summary",
  "improve.lessons.list",
  "improve.lessons.get",
  "improve.lessons.search",
  "improve.probe.list",
  "improve.probe.status",
  "improve.probe.kill",
  "improve.probe.killAll",
  "improve.candidates.list",
  "improve.candidates.get",
  "improve.promotions.list",
  "improve.promotions.get",
  "improve.promotions.rollback",
  "integrity.status",
  "integrity.check",
  "snapshot.list",
  "subagent.list",
  "subagent.status",
  "skills.list",
  "skills.get",
  "skills.validate",
  "sources.list",
  "memory.search",
  "sessions.list",
  "sessions.get",
  "sessions.search",
  "cron.list",
  "scheduler.history",
  "scheduler.receipts",
  "scheduler.missed",
  "approval.list",
  "agent.cancel",
  "subagent.kill",
  "subagent.killAll",
  "snapshot.restore",
  "persistent.checkpoints",
  "persistent.rollback",
  "workflows.discover",
  "workflows.validate",
  "workflows.status",
  "workflows.listRuns",
  "vcs.worktree.list",
  "vcs.worktree.diff",
]);

export function isForensicOrRecoveryRpc(method: string): boolean {
  return FORENSIC_RPC_METHODS.has(method);
}
