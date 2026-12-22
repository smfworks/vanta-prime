export type ImproveTab = "proposals" | "evidence" | "lessons";

export interface ImproveEvidenceRef {
  evidenceId: string;
  evidenceSha256: string;
}

export interface ImproveEvidenceRecord {
  evidenceId: string;
  evidenceSha256: string;
  createdAt: string;
  source: string;
  sessionId: string;
  failureClass?: string;
  summary: string;
  untrustedData: true;
}

export interface ImproveEvidenceRow {
  record: ImproveEvidenceRecord;
  integrity: { ok: boolean; expected: string; actual: string };
}

export interface ImproveLessonRecord {
  lessonId: string;
  scope: string;
  failureClass: string;
  title: string;
  pattern: string;
  guidance: string;
  evidenceRefs: ImproveEvidenceRef[];
  status: string;
  suggestOnly: true;
}

export interface ImproveCandidateRecord {
  candidateId: string;
  targetKind: string;
  targetPath: string;
  candidateContent: string;
  status: string;
  probeId?: string;
  evidenceRefs: ImproveEvidenceRef[];
  lessonIds: string[];
  validationErrors?: string[];
  createdAt?: string;
}

export interface ImproveProbeRecord {
  probeId: string;
  status: string;
  isolation: string;
  baselinePassCount: number;
  candidatePassCount: number;
  totalFixtures: number;
  regressions: number;
}

export interface ImprovePromotionRecord {
  promotionId: string;
  candidateId: string;
  probeId: string;
  targetPath: string;
  status: string;
  prePromotionSnapshotId?: string;
  approvedBy?: string;
  rollbackReason?: string;
  judgeVeto?: { rejected: true; reason: string };
  shadow: {
    requiredRuns: number;
    successCount: number;
    failureCount: number;
  };
}

export interface ImproveGateView {
  verifyPass: boolean | null;
  verifyStatus: "VERIFY_PASS" | "pending" | "unknown";
  fixtureCount: number | null;
  regressions: number | null;
  probeStatus: string | null;
  judgeStatus: "none" | "accept" | "reject";
  humanApprovalRequired: true;
  eligible: boolean;
  reasons: string[];
}

export interface ImproveCandidateView {
  candidate: ImproveCandidateRecord;
  diffPreview: string;
  probe: ImproveProbeRecord | null;
  gates: ImproveGateView;
}

export interface ImprovePromotionView {
  promotion: ImprovePromotionRecord;
  candidate: ImproveCandidateRecord | null;
  diffPreview: string;
  probe: ImproveProbeRecord | null;
  gates: ImproveGateView;
}

export function statusTone(
  status: string
): "verified" | "warn" | "block" | "muted" {
  switch (status) {
    case "promoted":
    case "probed":
    case "passed":
    case "validated":
      return "verified";
    case "shadow":
    case "pending_approval":
    case "draft":
      return "warn";
    case "rolled_back":
    case "rejected":
    case "failed":
    case "fallback":
    case "validation_failed":
    case "killed":
      return "block";
    case "no_change":
    case "archived":
    case "superseded":
      return "muted";
    default:
      return "muted";
  }
}

export function shortHash(value: string | undefined): string {
  if (!value) return "—";
  return value.length > 16 ? `${value.slice(0, 12)}…` : value;
}

export type PipelineStage =
  | "evidence"
  | "lesson"
  | "candidate"
  | "probe"
  | "approval"
  | "shadow"
  | "active";

export const PIPELINE_STAGES: ReadonlyArray<{ id: PipelineStage; label: string; hint: string }> = [
  { id: "evidence", label: "Evidence", hint: "Recorded failures" },
  { id: "lesson", label: "Lesson", hint: "What they suggest" },
  { id: "candidate", label: "Candidate", hint: "Drafts being checked" },
  { id: "probe", label: "Probe", hint: "Ready to test" },
  { id: "approval", label: "Your approval", hint: "Tested, waiting for you" },
  { id: "shadow", label: "Shadow", hint: "Live, on trial" },
  { id: "active", label: "Active", hint: "Live and accepted" },
];

/** One proposal with its latest promotion. Either side can be missing, never both. */
export interface PipelineItem {
  id: string;
  candidate: ImproveCandidateRecord | null;
  promotion: ImprovePromotionRecord | null;
  targetPath: string;
  /** "closed" items were rejected, failed validation or were rolled back. */
  stage: Exclude<PipelineStage, "evidence" | "lesson"> | "closed";
}

const isLive = (promotion: ImprovePromotionRecord): boolean =>
  promotion.status === "shadow" || promotion.status === "promoted";

function stageOf(
  candidate: ImproveCandidateRecord | null,
  promotion: ImprovePromotionRecord | null
): PipelineItem["stage"] {
  if (promotion?.status === "shadow") return "shadow";
  if (promotion?.status === "promoted") return "active";
  if (promotion?.status === "rolled_back") return "closed";
  switch (candidate?.status) {
    case "draft":
      return "candidate";
    case "validated":
      return "probe";
    case "probed":
      return "approval";
    default:
      return "closed";
  }
}

export function pipelineItems(
  candidates: readonly ImproveCandidateRecord[],
  promotions: readonly ImprovePromotionRecord[]
): PipelineItem[] {
  const latest = new Map<string, ImprovePromotionRecord>();
  for (const promotion of promotions) {
    const current = latest.get(promotion.candidateId);
    // The list is newest first, but a live promotion always matters most.
    if (!current || (isLive(promotion) && !isLive(current))) {
      latest.set(promotion.candidateId, promotion);
    }
  }
  const items = candidates.map((candidate): PipelineItem => {
    const promotion = latest.get(candidate.candidateId) ?? null;
    latest.delete(candidate.candidateId);
    return {
      id: candidate.candidateId,
      candidate,
      promotion,
      targetPath: candidate.targetPath,
      stage: stageOf(candidate, promotion),
    };
  });
  // A live change stays visible, and can be rolled back, without its proposal.
  for (const promotion of latest.values()) {
    items.push({
      id: promotion.candidateId,
      candidate: null,
      promotion,
      targetPath: promotion.targetPath,
      stage: stageOf(null, promotion),
    });
  }
  return items;
}

export function pipelineCounts(
  items: readonly PipelineItem[],
  evidenceCount: number,
  lessonCount: number
): Record<PipelineStage, number> {
  const counts: Record<PipelineStage, number> = {
    evidence: evidenceCount,
    lesson: lessonCount,
    candidate: 0,
    probe: 0,
    approval: 0,
    shadow: 0,
    active: 0,
  };
  for (const item of items) if (item.stage !== "closed") counts[item.stage] += 1;
  return counts;
}

export function stageLabel(stage: PipelineItem["stage"]): string {
  switch (stage) {
    case "candidate":
      return "Draft";
    case "probe":
      return "Ready to probe";
    case "approval":
      return "Waiting for your approval";
    case "shadow":
      return "In shadow";
    case "active":
      return "Active";
    case "closed":
      return "Closed";
    default: {
      const exhaustive: never = stage;
      return exhaustive;
    }
  }
}

export function closedReason(item: PipelineItem): string {
  if (item.promotion?.status === "rolled_back") {
    return `Rolled back${item.promotion.rollbackReason ? `: ${item.promotion.rollbackReason}` : "."}`;
  }
  switch (item.candidate?.status) {
    case "validation_failed":
    case "fallback":
      return `The proposal failed validation${
        item.candidate.validationErrors?.length
          ? `: ${item.candidate.validationErrors.join(" ")}`
          : "."
      }`;
    case "rejected":
      return "Rejected. Nothing was changed.";
    default:
      return "Closed. Nothing more to do.";
  }
}

const TARGET_NAMES: Record<string, string> = {
  skill: "skill",
  skill_resource: "skill resource",
  memory_note: "memory note",
  prompt_text: "prompt text",
  tighten_verify_check: "verification check",
};

export interface CandidateStory {
  /** What went wrong. */
  problem: string;
  detail?: string;
  /** What would change. */
  change: string;
  guidance?: string;
}

export function candidateStory(
  item: PipelineItem,
  lessons: readonly ImproveLessonRecord[],
  evidence: readonly ImproveEvidenceRow[]
): CandidateStory {
  const { candidate } = item;
  const refs = new Set(candidate?.evidenceRefs.map((ref) => ref.evidenceId));
  const lesson =
    lessons.find((row) => candidate?.lessonIds.includes(row.lessonId)) ??
    lessons.find((row) => row.evidenceRefs.some((ref) => refs.has(ref.evidenceId)));
  const record = evidence.find((row) => refs.has(row.record.evidenceId))?.record;
  const kind = TARGET_NAMES[candidate?.targetKind ?? ""] ?? "file";
  const verb = candidate?.targetKind === "tighten_verify_check" ? "Tighten" : "Update";
  return {
    problem: lesson?.title ?? record?.summary ?? "The linked evidence is no longer available.",
    detail: lesson ? (record?.summary ?? lesson.pattern) : undefined,
    change: `${verb} the ${kind} ${item.targetPath}`,
    guidance: lesson?.guidance,
  };
}

export type NextActionKind = "probe" | "approve" | "record" | "rollback";

export interface NextAction {
  kind: NextActionKind;
  label: string;
  /** Says what pressing the button does. */
  hint: string;
  /** Not empty when the action is unavailable. */
  blocked: string[];
}

const LOCKED = "Integrity lockdown is active. Only rollback is available.";

export function nextAction(
  item: PipelineItem,
  items: readonly PipelineItem[],
  gates: ImproveGateView | null,
  lockdown: { active: boolean; restoreBlocked: string | null }
): NextAction | null {
  const locked = lockdown.active ? [LOCKED] : [];
  switch (item.stage) {
    case "probe":
      return {
        kind: "probe",
        label: "Probe",
        hint: "Tests the change in an isolated copy. Your workspace is not touched.",
        blocked: locked,
      };
    case "approval": {
      const blocked = gates ? (gates.eligible ? [] : [...gates.reasons]) : ["Checking the gates…"];
      const other = items.find(
        (row) => row.id !== item.id && row.targetPath === item.targetPath && row.promotion && isLive(row.promotion)
      );
      if (other) {
        blocked.push(`Another improvement to ${item.targetPath} is live. Roll that one back first.`);
      }
      return {
        kind: "approve",
        label: "Approve",
        hint: "Writes the change to your workspace and starts its shadow trial.",
        blocked,
      };
    }
    case "shadow": {
      const { successCount, requiredRuns } = item.promotion!.shadow;
      const last = successCount + 1 >= requiredRuns;
      return {
        kind: "record",
        label: last ? "Activate" : "Record a clean run",
        hint: last
          ? "Records the final clean run and accepts the change."
          : `${successCount} of ${requiredRuns} clean runs recorded. Record one each time the change works as intended.`,
        blocked: locked,
      };
    }
    case "active":
      return {
        kind: "rollback",
        label: "Roll back",
        hint: "Restores the content from before the improvement was approved.",
        blocked: lockdown.restoreBlocked ? [lockdown.restoreBlocked] : [],
      };
    case "candidate":
    case "closed":
      return null;
    default: {
      const exhaustive: never = item.stage;
      return exhaustive;
    }
  }
}
