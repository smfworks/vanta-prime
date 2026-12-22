import type { IntegrityLockdownShape, IntegrityStatusShape } from "./types.js";

/**
 * The gateway methods the recovery guide calls. A test checks each one against
 * the gateway's own lockdown allowlist.
 */
export const RECOVERY_METHODS = {
  recheck: "integrity.check",
  restore: "snapshot.restore",
  rollback: "improve.promotions.rollback",
} as const;

/** What a lockdown refuses, in the operator's words. */
export const LOCKDOWN_BLOCKED = [
  "Agent replies and tool use",
  "Changes to settings, sources, skills and schedules",
  "Improvement probes and approvals",
] as const;

/** Null means that the gateway has not said. */
export function auditChainHealthy(
  lockdown: IntegrityLockdownShape,
  status: IntegrityStatusShape | null
): boolean | null {
  if (typeof status?.auditChainValid === "boolean") return status.auditChainValid;
  return typeof lockdown.auditBrokenAtId === "number" ? false : null;
}

export function sourcesHealthy(
  lockdown: IntegrityLockdownShape,
  status: IntegrityStatusShape | null
): boolean | null {
  if (typeof status?.sourcesValid === "boolean") return status.sourcesValid;
  return lockdown.badSourceIds?.length ? false : null;
}

export function describeFailures(
  lockdown: IntegrityLockdownShape,
  status: IntegrityStatusShape | null
): string[] {
  const failures: string[] = [];
  if (auditChainHealthy(lockdown, status) === false) {
    const at = status?.brokenAtId ?? lockdown.auditBrokenAtId;
    failures.push(
      typeof at === "number" && at > 0
        ? `The audit log no longer matches its recorded hashes. The first problem is at event #${at}.`
        : "The audit log no longer matches its recorded hashes."
    );
  }
  if (sourcesHealthy(lockdown, status) === false) {
    const ids = status?.badSourceIds?.length ? status.badSourceIds : (lockdown.badSourceIds ?? []);
    failures.push(
      ids.length > 0
        ? `Validated source content changed outside Vanta Prime: ${ids.join(", ")}.`
        : "Validated source content changed outside Vanta Prime."
    );
  }
  return failures;
}

/**
 * Why restore and rollback would be refused right now, or null when they work.
 * Lockdown allows both calls, but each one first requires a verified audit log.
 */
export function restoreBlockedReason(
  lockdown: IntegrityLockdownShape,
  status: IntegrityStatusShape | null
): string | null {
  return lockdown.active && auditChainHealthy(lockdown, status) === false
    ? "The gateway refuses restores and rollbacks until the audit log verifies, because it can't prove that a snapshot is genuine."
    : null;
}

/** Checks pass again, but only a restart ends a lockdown. */
export function readyToRestart(
  lockdown: IntegrityLockdownShape,
  status: IntegrityStatusShape | null
): boolean {
  return (
    lockdown.active && status?.auditChainValid === true && status.sourcesValid === true
  );
}
