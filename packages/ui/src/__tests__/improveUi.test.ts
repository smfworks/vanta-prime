import { describe, expect, it } from "vitest";
import {
  candidateStory,
  closedReason,
  nextAction,
  pipelineCounts,
  pipelineItems,
  shortHash,
  statusTone,
  type ImproveCandidateRecord,
  type ImproveGateView,
  type ImprovePromotionRecord,
} from "../improveUi.js";

describe("improve UI helpers", () => {
  it("maps promotion and candidate statuses to badge tones", () => {
    expect(statusTone("promoted")).toBe("verified");
    expect(statusTone("shadow")).toBe("warn");
    expect(statusTone("rolled_back")).toBe("block");
    expect(statusTone("no_change")).toBe("muted");
  });

  it("shortens evidence hashes for operator lists", () => {
    expect(shortHash("a".repeat(64))).toBe(`${"a".repeat(12)}…`);
    expect(shortHash(undefined)).toBe("—");
  });
});

const candidate = (id: string, status: string, path = `skills/${id}/SKILL.md`): ImproveCandidateRecord => ({
  candidateId: id,
  targetKind: "skill",
  targetPath: path,
  candidateContent: "",
  status,
  evidenceRefs: [{ evidenceId: "ev1", evidenceSha256: "a" }],
  lessonIds: [],
});
const promotion = (
  candidateId: string,
  status: string,
  successCount = 0
): ImprovePromotionRecord => ({
  promotionId: `promo_${candidateId}_${status}`,
  candidateId,
  probeId: "probe",
  targetPath: `skills/${candidateId}/SKILL.md`,
  status,
  shadow: { requiredRuns: 3, successCount, failureCount: 0 },
});
const gates = (patch: Partial<ImproveGateView>): ImproveGateView => ({
  verifyPass: null,
  verifyStatus: "pending",
  fixtureCount: 1,
  regressions: 0,
  probeStatus: "passed",
  judgeStatus: "none",
  humanApprovalRequired: true,
  eligible: true,
  reasons: [],
  ...patch,
});
const open = { active: false, restoreBlocked: null };
const locked = { active: true, restoreBlocked: null };

describe("improvement pipeline", () => {
  it("places each proposal at one stage and counts them", () => {
    const items = pipelineItems(
      [
        candidate("draft", "draft"),
        candidate("ready", "validated"),
        candidate("tested", "probed"),
        candidate("trial", "probed"),
        candidate("live", "probed"),
        candidate("undone", "probed"),
        candidate("bad", "rejected"),
      ],
      [
        promotion("trial", "shadow"),
        promotion("live", "rolled_back"),
        promotion("live", "promoted"),
        promotion("undone", "rolled_back"),
        promotion("orphan", "shadow"),
      ]
    );
    expect(Object.fromEntries(items.map((item) => [item.id, item.stage]))).toEqual({
      draft: "candidate",
      ready: "probe",
      tested: "approval",
      trial: "shadow",
      live: "active",
      undone: "closed",
      bad: "closed",
      orphan: "shadow",
    });
    expect(pipelineCounts(items, 4, 2)).toEqual({
      evidence: 4,
      lesson: 2,
      candidate: 1,
      probe: 1,
      approval: 1,
      shadow: 2,
      active: 1,
    });
  });

  it("gives each stage one next action and explains when it is unavailable", () => {
    const at = (status: string, promo?: ImprovePromotionRecord) =>
      pipelineItems([candidate("x", status)], promo ? [promo] : []);
    const act = (items: ReturnType<typeof at>, view: ImproveGateView | null, lock = open) =>
      nextAction(items[0]!, items, view, lock);

    expect(act(at("validated"), null)).toMatchObject({ kind: "probe", blocked: [] });
    expect(act(at("validated"), null, locked)?.blocked[0]).toContain("lockdown");
    expect(act(at("probed"), gates({}))).toMatchObject({ label: "Approve", blocked: [] });
    expect(
      act(at("probed"), gates({ eligible: false, reasons: ["ProbeRun recorded 1 regression(s)."] }))
        ?.blocked
    ).toEqual(["ProbeRun recorded 1 regression(s)."]);
    // Until the gates are known, approval is not offered.
    expect(act(at("probed"), null)?.blocked).toHaveLength(1);
    expect(act(at("probed", promotion("x", "shadow", 1)), null)?.label).toBe("Record a clean run");
    expect(act(at("probed", promotion("x", "shadow", 2)), null)?.label).toBe("Activate");
    expect(act(at("probed", promotion("x", "promoted")), null, locked)).toMatchObject({
      kind: "rollback",
      blocked: [],
    });
    expect(
      act(at("probed", promotion("x", "promoted")), null, { active: true, restoreBlocked: "No." })
        ?.blocked
    ).toEqual(["No."]);
    expect(act(at("rejected"), null)).toBeNull();
    expect(closedReason(at("rejected")[0]!)).toContain("Rejected");
  });

  it("blocks approval while another improvement to the same file is live", () => {
    const items = pipelineItems(
      [candidate("new", "probed", "skills/old/SKILL.md"), candidate("old", "probed")],
      [promotion("old", "shadow")]
    );
    expect(nextAction(items[0]!, items, gates({}), open)?.blocked[0]).toContain(
      "skills/old/SKILL.md is live"
    );
  });

  it("leads with the lesson, then the evidence, then says that neither is left", () => {
    const [item] = pipelineItems([candidate("x", "probed")], []);
    const evidence = {
      record: {
        evidenceId: "ev1",
        evidenceSha256: "a",
        createdAt: "",
        source: "tool_error",
        sessionId: "s",
        summary: "The JSON did not parse.",
        untrustedData: true as const,
      },
      integrity: { ok: true, expected: "a", actual: "a" },
    };
    const lesson = {
      lessonId: "l1",
      scope: "skill",
      failureClass: "bad_input",
      title: "Check JSON after writing",
      pattern: "p",
      guidance: "Parse it again.",
      evidenceRefs: [{ evidenceId: "ev1", evidenceSha256: "a" }],
      status: "active",
      suggestOnly: true as const,
    };
    expect(candidateStory(item!, [lesson], [evidence])).toEqual({
      problem: "Check JSON after writing",
      detail: "The JSON did not parse.",
      change: "Update the skill skills/x/SKILL.md",
      guidance: "Parse it again.",
    });
    expect(candidateStory(item!, [], [evidence]).problem).toBe("The JSON did not parse.");
    expect(candidateStory(item!, [], []).problem).toContain("no longer available");
  });
});
