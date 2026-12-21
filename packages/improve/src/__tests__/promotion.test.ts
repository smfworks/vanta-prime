import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  scrubSecrets,
} from "@vanta-prime/policy";
import { EvidenceStore, SnapshotStore, Verifier, type EvidenceRecord } from "@vanta-prime/verify";
import {
  CandidateManager,
  PromotionError,
  PromotionManager,
  type CandidateEvidenceRef,
  type ProbeRun,
} from "../index.js";

const BASELINE_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary.
`;

const CANDIDATE_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary with dated headings.
`;

let workspace: string;
let evidenceStore: EvidenceStore;
let audit: AuditLog;
let snapshots: SnapshotStore;
let candidates: CandidateManager;
let promotions: PromotionManager;
let lockdown = false;
let skillValidatorFails = false;

function verifyAgainstStore(ref: CandidateEvidenceRef): boolean {
  const row = evidenceStore.get(ref.evidenceId);
  if (!row || !row.integrity.ok) return false;
  if (row.record.evidenceSha256 !== ref.evidenceSha256) return false;
  return evidenceStore.verifyIntegrity(row.record).ok;
}

async function recordEvidence(): Promise<EvidenceRecord> {
  return evidenceStore.record(
    {
      source: "post_check_fail",
      sessionId: "sess-promotions",
      agentId: "primary",
      failureClass: "bad_input",
      summary: "Skill draft failed validation",
      auditRefs: [{ seq: 1, hash: "a".repeat(64), event: "POST_CHECK_FAIL" }],
    },
    (text) => text
  );
}

function evidenceRef(record: EvidenceRecord): CandidateEvidenceRef {
  return { evidenceId: record.evidenceId, evidenceSha256: record.evidenceSha256 };
}

function passedProbe(overrides: Partial<ProbeRun> = {}): ProbeRun {
  const now = new Date().toISOString();
  return {
    probeId: "prb_aaaaaaaaaaaa",
    status: "passed",
    isolation: "sandbox-copy",
    profile: "local",
    baselinePassCount: 1,
    candidatePassCount: 1,
    totalFixtures: 1,
    regressions: 0,
    fixtureResults: [
      {
        fixtureId: "skill-present",
        baselinePassed: true,
        candidatePassed: true,
        outputExcerpt: "ok",
      },
    ],
    candidateDiffSha256: "b".repeat(64),
    evidenceRefs: [],
    usage: { rounds: 1, activeMs: 1, tokens: 0 },
    createdAt: now,
    startedAt: now,
    endedAt: now,
    ...overrides,
  };
}

function skillPath(): string {
  return path.join(workspace, "skills", "foo", "SKILL.md");
}

async function proposeValidated(): Promise<string> {
  const evidence = await recordEvidence();
  const candidate = await candidates.propose({
    targetKind: "skill",
    targetPath: "skills/foo/SKILL.md",
    candidateContent: CANDIDATE_SKILL,
    evidenceRefs: [evidenceRef(evidence)],
  });
  expect(candidate.status).toBe("validated");
  return candidate.candidateId;
}

async function proposeAndProbe(probe: ProbeRun = passedProbe()): Promise<string> {
  const candidateId = await proposeValidated();
  const probed = candidates.attachProbeResult(candidateId, probe);
  expect(probed.status).toBe(probe.status === "passed" && probe.regressions === 0 ? "probed" : "rejected");
  return candidateId;
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-promotions-"));
  fs.mkdirSync(path.join(workspace, "skills", "foo"), { recursive: true });
  fs.writeFileSync(skillPath(), BASELINE_SKILL, "utf8");
  evidenceStore = new EvidenceStore({ workspaceRoot: workspace });
  audit = new AuditLog(path.join(workspace, "vanta.db"));
  snapshots = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
  lockdown = false;
  skillValidatorFails = false;
  const settings = applySettingsPatch(
    loadDefaultSettings(workspace),
    {
      capabilities: {
        "skills.selfModify": { enabled: true, approval: "allow" },
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
        "memory.autoPersist": { enabled: true, approval: "allow" },
      },
    },
    workspace
  );
  const policy = new PolicyEngine(settings, { audit });
  const verifier = new Verifier({
    policy,
    workspaceRoot: workspace,
    skillValidator: (raw, folderName) => {
      if (skillValidatorFails) {
        return { ok: false, errors: ["injected post-check failure"] };
      }
      return raw.includes("name:") && Boolean(folderName)
        ? { ok: true }
        : { ok: false, errors: ["invalid skill"] };
    },
  });
  candidates = new CandidateManager({
    workspaceRoot: workspace,
    verifyEvidence: verifyAgainstStore,
    scrubFn: (text) => scrubSecrets(text),
    snapshots,
    audit,
    isLockdownActive: () => lockdown,
  });
  promotions = new PromotionManager({
    workspaceRoot: workspace,
    candidates,
    snapshots,
    verifier,
    audit,
    getProbe: (probeId) => (probeId === "prb_aaaaaaaaaaaa" ? passedProbe() : null),
    isLockdownActive: () => lockdown,
  });
});

afterEach(() => {
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("PromotionManager eligibility", () => {
  it("rejects an unprobed candidate, regressions, missing human approval, and a judge veto", async () => {
    const unprobedId = await proposeValidated();
    const unprobed = candidates.get(unprobedId)!;
    const unprobedEligibility = promotions.evaluatePromotionEligibility(unprobed, null, {
      approvedBy: "operator",
    });
    expect(unprobedEligibility.eligible).toBe(false);
    expect(unprobedEligibility.reasons.join(" ")).toMatch(/probe/i);

    const probedId = await proposeAndProbe();
    const probed = candidates.get(probedId)!;
    const regression = promotions.evaluatePromotionEligibility(
      probed,
      passedProbe({ regressions: 1, candidatePassCount: 0 }),
      { approvedBy: "operator" }
    );
    expect(regression.eligible).toBe(false);
    expect(regression.reasons.join(" ")).toMatch(/regression/i);

    const missingApproval = promotions.evaluatePromotionEligibility(probed, passedProbe(), {});
    expect(missingApproval.eligible).toBe(false);
    expect(missingApproval.reasons.join(" ")).toMatch(/approval|approvedBy/i);

    const vetoed = promotions.evaluatePromotionEligibility(probed, passedProbe(), {
      approvedBy: "operator",
      judgeVerdict: "reject",
    });
    expect(vetoed.eligible).toBe(false);
    expect(vetoed.reasons.join(" ")).toMatch(/judge|veto|reject/i);
  });

  it("never treats a model judge accept as approval without deterministic checks and a human", async () => {
    const unprobedId = await proposeValidated();
    const unprobed = candidates.get(unprobedId)!;
    const judgeOnly = promotions.evaluatePromotionEligibility(unprobed, null, {
      judgeVerdict: "accept",
    });
    expect(judgeOnly.eligible).toBe(false);

    const probedId = await proposeAndProbe();
    const probed = candidates.get(probedId)!;
    const acceptWithoutHuman = promotions.evaluatePromotionEligibility(probed, passedProbe(), {
      judgeVerdict: "accept",
    });
    expect(acceptWithoutHuman.eligible).toBe(false);

    await expect(
      promotions.promoteToShadow({
        candidateId: probedId,
        approvedBy: "",
        judgeVerdict: "accept",
      })
    ).rejects.toBeInstanceOf(PromotionError);
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(BASELINE_SKILL);
  });

  it("blocks promotion during integrity lockdown", async () => {
    const candidateId = await proposeAndProbe();
    lockdown = true;
    const eligibility = promotions.evaluatePromotionEligibility(
      candidates.get(candidateId)!,
      passedProbe(),
      { approvedBy: "operator" }
    );
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons.join(" ")).toMatch(/INTEGRITY_LOCKDOWN|lockdown/i);
    await expect(
      promotions.promoteToShadow({ candidateId, approvedBy: "operator" })
    ).rejects.toMatchObject({ code: "INTEGRITY_LOCKDOWN" });
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(BASELINE_SKILL);
  });
});

describe("PromotionManager shadow, rollback, and no-change", () => {
  it("records no_change without touching the trusted baseline", async () => {
    const candidateId = await proposeAndProbe();
    const record = promotions.recordNoChange({
      candidateId,
      reason: "operator declined the candidate",
    });
    expect(record.status).toBe("no_change");
    expect(record.promotionId).toMatch(/^prm_[a-f0-9]{12}$/);
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(BASELINE_SKILL);
    expect(audit.tail(20).map((event) => event.code)).toContain("IMPROVE_PROMOTION_NO_CHANGE");
  });

  it("captures a pre-promotion snapshot, writes the candidate, and auto-rolls back on regression", async () => {
    const candidateId = await proposeAndProbe();
    const shadow = await promotions.promoteToShadow({
      candidateId,
      approvedBy: "operator",
      requiredShadowRuns: 2,
    });
    expect(shadow.status).toBe("shadow");
    expect(shadow.prePromotionSnapshotId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(snapshots.getSnapshot(shadow.prePromotionSnapshotId)?.path).toBe("skills/foo/SKILL.md");
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(CANDIDATE_SKILL);
    expect(audit.tail(40).map((event) => event.code)).toContain("IMPROVE_PROMOTED_SHADOW");

    const rolled = await promotions.recordShadowOutcome({
      promotionId: shadow.promotionId,
      passed: false,
      reason: "injected shadow regression",
      evidenceId: "ev_bbbbbbbbbbbb",
    });
    expect(rolled.status).toBe("rolled_back");
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(BASELINE_SKILL);
    const rollback = audit.tail(40).find((event) => event.code === "IMPROVE_AUTO_ROLLBACK");
    expect(rollback).toBeDefined();
    expect(rollback?.reason).toContain(shadow.promotionId);
    expect(rollback?.reason).toContain(shadow.prePromotionSnapshotId);
  });

  it("auto-rolls back when Verifier.postCheck fails after the live write", async () => {
    const candidateId = await proposeAndProbe();
    skillValidatorFails = true;
    const result = await promotions.promoteToShadow({
      candidateId,
      approvedBy: "operator",
    });
    expect(result.status).toBe("rolled_back");
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(BASELINE_SKILL);
    expect(audit.tail(40).map((event) => event.code)).toContain("IMPROVE_AUTO_ROLLBACK");
  });

  it("finalizes to promoted after the required clean shadow runs", async () => {
    const candidateId = await proposeAndProbe();
    const shadow = await promotions.promoteToShadow({
      candidateId,
      approvedBy: "operator",
      requiredShadowRuns: 2,
    });
    const first = await promotions.recordShadowOutcome({
      promotionId: shadow.promotionId,
      passed: true,
    });
    expect(first.status).toBe("shadow");
    expect(first.shadow.successCount).toBe(1);

    const finalized = await promotions.recordShadowOutcome({
      promotionId: shadow.promotionId,
      passed: true,
    });
    expect(finalized.status).toBe("promoted");
    expect(finalized.shadow.successCount).toBe(2);
    expect(fs.readFileSync(skillPath(), "utf8")).toBe(CANDIDATE_SKILL);
    expect(audit.tail(40).map((event) => event.code)).toContain("IMPROVE_PROMOTION_FINALIZED");
  });
});
