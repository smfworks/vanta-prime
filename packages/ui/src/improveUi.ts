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
