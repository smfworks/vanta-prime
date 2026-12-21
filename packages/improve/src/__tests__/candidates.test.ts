import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog, scrubSecrets } from "@vanta-prime/policy";
import { EvidenceStore, type EvidenceRecord } from "@vanta-prime/verify";
import {
  CandidateError,
  CandidateManager,
  CANDIDATE_RETRY_EXHAUSTED,
  THIN_EVIDENCE,
  validateCandidateScope,
  type CandidateEvidenceRef,
  type TightenVerifyCheckProposal,
} from "../index.js";

const VALID_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary.
`;

const INVALID_SKILL = `---
name: foo
---

Missing description.
`;

let workspace: string;
let evidenceStore: EvidenceStore;
let audit: AuditLog;
let candidates: CandidateManager;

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
      sessionId: "sess-candidates",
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

function tightenProposal(
  overrides: Partial<TightenVerifyCheckProposal> = {}
): TightenVerifyCheckProposal {
  return {
    checkId: "artifact-non-empty",
    description: "Require a non-empty artifact after write.",
    targetTool: "fs_write",
    assertion: "non_empty",
    tightenOnly: true,
    ...overrides,
  };
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-candidates-"));
  evidenceStore = new EvidenceStore({ workspaceRoot: workspace });
  audit = new AuditLog(path.join(workspace, "vanta.db"));
  candidates = new CandidateManager({
    workspaceRoot: workspace,
    verifyEvidence: verifyAgainstStore,
    scrubFn: (text) => scrubSecrets(text),
    audit,
  });
});

afterEach(() => {
  audit.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("validateCandidateScope", () => {
  it("accepts allowlisted skill, resource, memory, and prompt targets", () => {
    expect(validateCandidateScope("skill", "skills/foo/SKILL.md")).toEqual({ ok: true });
    expect(validateCandidateScope("skill_resource", "skills/foo/resources/guide.md")).toEqual({
      ok: true,
    });
    expect(validateCandidateScope("memory_note", "memory/notes.md")).toEqual({ ok: true });
    expect(validateCandidateScope("prompt_text", "prompts/style.md")).toEqual({ ok: true });
  });

  it("rejects disallowed and protected targets", () => {
    const denied = [
      ["skill", "policy.json"],
      ["skill", "packages/policy/src/engine.ts"],
      ["prompt_text", "packages/verify/src/verifier.ts"],
      ["memory_note", "lockdown.json"],
      ["prompt_text", ".env"],
      ["memory_note", "../outside.md"],
      ["skill", "snapshots/index.json"],
      ["memory_note", "audit.jsonl"],
    ] as const;
    for (const [kind, target] of denied) {
      const result = validateCandidateScope(kind, target);
      expect(result.ok).toBe(false);
    }
  });
});

describe("CandidateManager", () => {
  it("proposes validated candidates for allowlisted targets", async () => {
    const evidence = await recordEvidence();
    const skill = await candidates.propose({
      targetKind: "skill",
      targetPath: "skills/foo/SKILL.md",
      candidateContent: VALID_SKILL,
      evidenceRefs: [evidenceRef(evidence)],
    });
    expect(skill.candidateId).toMatch(/^cnd_[a-f0-9]{12}$/);
    expect(skill.status).toBe("validated");
    expect(skill.validationAttempts).toBe(1);

    const resource = await candidates.propose({
      targetKind: "skill_resource",
      targetPath: "skills/foo/resources/guide.md",
      candidateContent: "Use short sentences and cite the source note.\n",
      evidenceRefs: [evidenceRef(evidence)],
    });
    expect(resource.status).toBe("validated");

    const memory = await candidates.propose({
      targetKind: "memory_note",
      targetPath: "memory/notes.md",
      candidateContent: "Prefer dated headings in durable notes.\n",
      evidenceRefs: [evidenceRef(evidence)],
    });
    expect(memory.status).toBe("validated");

    const prompt = await candidates.propose({
      targetKind: "prompt_text",
      targetPath: "prompts/style.md",
      candidateContent: "Write in a calm, concrete voice.\n",
      evidenceRefs: [evidenceRef(evidence)],
    });
    expect(prompt.status).toBe("validated");
    expect(fs.existsSync(path.join(workspace, "improve", "candidates", `${skill.candidateId}.json`))).toBe(
      true
    );
    expect(fs.existsSync(path.join(workspace, "skills", "foo", "SKILL.md"))).toBe(false);
  });

  it("rejects protected targets and thin evidence", async () => {
    const evidence = await recordEvidence();
    await expect(
      candidates.propose({
        targetKind: "skill",
        targetPath: "policy.json",
        candidateContent: VALID_SKILL,
        evidenceRefs: [evidenceRef(evidence)],
      })
    ).rejects.toBeInstanceOf(CandidateError);

    await expect(
      candidates.propose({
        targetKind: "skill",
        targetPath: "skills/foo/SKILL.md",
        candidateContent: VALID_SKILL,
        evidenceRefs: [],
      })
    ).rejects.toMatchObject({ code: THIN_EVIDENCE });

    await expect(
      candidates.propose({
        targetKind: "skill",
        targetPath: "skills/foo/SKILL.md",
        candidateContent: VALID_SKILL,
        evidenceRefs: [
          { evidenceId: evidence.evidenceId, evidenceSha256: "b".repeat(64) },
        ],
      })
    ).rejects.toMatchObject({ code: THIN_EVIDENCE });
  });

  it("retries invalid SKILL.md once, then falls back and refuses a third attempt", async () => {
    const evidence = await recordEvidence();
    const proposed = await candidates.propose({
      targetKind: "skill",
      targetPath: "skills/foo/SKILL.md",
      candidateContent: INVALID_SKILL,
      evidenceRefs: [evidenceRef(evidence)],
    });
    expect(proposed.status).toBe("validation_failed");
    expect(proposed.validationAttempts).toBe(1);

    const fallback = await candidates.retryValidation(proposed.candidateId, INVALID_SKILL);
    expect(fallback.status).toBe("fallback");
    expect(fallback.validationAttempts).toBe(2);
    expect(fallback.baselineSha256).toBeNull();

    await expect(
      candidates.retryValidation(proposed.candidateId, VALID_SKILL)
    ).rejects.toMatchObject({ code: CANDIDATE_RETRY_EXHAUSTED });

    const codes = audit.tail(20).map((event) => event.code);
    expect(codes).toContain("IMPROVE_CANDIDATE_FALLBACK");
  });

  it("accepts additive tighten-only checks after repeated prose failures and rejects weakening", async () => {
    const evidence = await recordEvidence();
    const tooSoon = await candidates.propose({
      targetKind: "tighten_verify_check",
      targetPath: "verify-proposals/artifact-non-empty.json",
      candidateContent: JSON.stringify(tightenProposal()),
      evidenceRefs: [evidenceRef(evidence)],
      tightenCheck: tightenProposal(),
      priorProseFailureCount: 1,
    });
    expect(tooSoon.status).toBe("validation_failed");
    expect(tooSoon.validationErrors.join(" ")).toMatch(/priorProseFailureCount/);

    const weakened = await candidates.propose({
      targetKind: "tighten_verify_check",
      targetPath: "verify-proposals/artifact-non-empty.json",
      candidateContent: JSON.stringify(
        tightenProposal({ description: "Disable the existing verifier check." })
      ),
      evidenceRefs: [evidenceRef(evidence)],
      tightenCheck: tightenProposal({ description: "Disable the existing verifier check." }),
      priorProseFailureCount: 2,
    });
    expect(weakened.status).toBe("validation_failed");

    const accepted = await candidates.propose({
      targetKind: "tighten_verify_check",
      targetPath: "verify-proposals/artifact-non-empty.json",
      candidateContent: JSON.stringify(tightenProposal()),
      evidenceRefs: [evidenceRef(evidence)],
      tightenCheck: tightenProposal(),
      priorProseFailureCount: 2,
    });
    expect(accepted.status).toBe("validated");
    expect(accepted.tightenCheck?.tightenOnly).toBe(true);
  });
});
