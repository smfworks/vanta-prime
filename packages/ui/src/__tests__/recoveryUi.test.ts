import { describe, expect, it } from "vitest";
import { isForensicOrRecoveryRpc } from "../../../gateway/src/integrity.js";
import {
  RECOVERY_METHODS,
  describeFailures,
  readyToRestart,
  restoreBlockedReason,
} from "../recoveryUi.js";
import type { IntegrityStatusShape } from "../types.js";

const lockdown = { active: true, reason: "failed", detectedAt: "2026-01-01T00:00:00.000Z" };
const status = (patch: Partial<IntegrityStatusShape>): IntegrityStatusShape => ({
  ok: false,
  lockdown,
  auditChainValid: true,
  sourcesValid: true,
  brokenAtId: null,
  badSourceIds: [],
  ...patch,
});

describe("lockdown recovery", () => {
  it("offers only calls that the gateway accepts during a lockdown", () => {
    for (const method of Object.values(RECOVERY_METHODS)) {
      expect(isForensicOrRecoveryRpc(method), method).toBe(true);
    }
  });

  it("names what failed", () => {
    expect(
      describeFailures(
        lockdown,
        status({
          auditChainValid: false,
          brokenAtId: 7,
          sourcesValid: false,
          badSourceIds: ["SRC-1"],
        })
      )
    ).toEqual([expect.stringContaining("event #7"), expect.stringContaining("SRC-1")]);
    expect(describeFailures({ ...lockdown, auditBrokenAtId: 3 }, null)[0]).toContain("#3");
    expect(describeFailures(lockdown, null)).toEqual([]);
  });

  it("does not offer a restore that the gateway would refuse", () => {
    expect(restoreBlockedReason(lockdown, status({ auditChainValid: false }))).toContain("audit log");
    expect(restoreBlockedReason({ ...lockdown, auditBrokenAtId: 1 }, null)).not.toBeNull();
    expect(restoreBlockedReason(lockdown, status({ sourcesValid: false }))).toBeNull();
    expect(
      restoreBlockedReason({ ...lockdown, active: false }, status({ auditChainValid: false }))
    ).toBeNull();
  });

  it("asks for a restart only when every check passes", () => {
    expect(readyToRestart(lockdown, status({}))).toBe(true);
    expect(readyToRestart(lockdown, status({ sourcesValid: false }))).toBe(false);
    expect(readyToRestart(lockdown, null)).toBe(false);
  });
});
