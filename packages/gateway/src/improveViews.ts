import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  unifiedDiffPreview,
  type CandidateChange,
  type ProbeRun,
  type PromotionManager,
  type PromotionRecord,
} from "@vanta-prime/improve";
import type { SnapshotStore } from "@vanta-prime/verify";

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

export interface CandidateView {
  candidate: CandidateChange;
  diffPreview: string;
  probe: ProbeRun | null;
  gates: ImproveGateView;
}

export interface PromotionView {
  promotion: PromotionRecord;
  candidate: CandidateChange | null;
  diffPreview: string;
  probe: ProbeRun | null;
  gates: ImproveGateView;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function readUtf8IfFile(filePath: string): string | null {
  try {
    const stats = fs.lstatSync(filePath);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function readCandidateBaseline(
  workspaceRoot: string,
  snapshots: SnapshotStore,
  candidate: CandidateChange
): string | null {
  if (candidate.priorSnapshotId) {
    const snapshot = snapshots.getSnapshot(candidate.priorSnapshotId);
    if (snapshot?.beforeSha256) {
      const blob = readUtf8IfFile(path.join(workspaceRoot, "snapshots", snapshot.beforeSha256));
      if (blob !== null) return blob;
    }
    if (snapshot && snapshot.beforeSha256 === null) return null;
  }
  const live = readUtf8IfFile(path.join(workspaceRoot, candidate.targetPath));
  if (live !== null && candidate.baselineSha256 && sha256Hex(live) === candidate.baselineSha256) {
    return live;
  }
  if (candidate.baselineSha256) {
    const blob = readUtf8IfFile(path.join(workspaceRoot, "snapshots", candidate.baselineSha256));
    if (blob !== null) return blob;
  }
  return live;
}

function judgeStatusFor(promotion: PromotionRecord | null): ImproveGateView["judgeStatus"] {
  if (promotion?.judgeVeto?.rejected) return "reject";
  return "none";
}

function verifyStatusFor(promotion: PromotionRecord | null): ImproveGateView["verifyStatus"] {
  if (!promotion) return "pending";
  switch (promotion.status) {
    case "shadow":
    case "promoted":
    case "rolled_back":
      return "VERIFY_PASS";
    case "pending_approval":
    case "rejected":
    case "no_change":
      return "pending";
    default: {
      const exhaustive: never = promotion.status;
      return exhaustive;
    }
  }
}

export function buildGateView(input: {
  candidate: CandidateChange | null;
  probe: ProbeRun | null;
  promotion: PromotionRecord | null;
  promotions: PromotionManager | null;
  lockdownActive: boolean;
}): ImproveGateView {
  const eligibility =
    input.promotions && input.candidate
      ? input.promotions.evaluatePromotionEligibility(input.candidate, input.probe, {
          approvedBy: "operator",
          lockdownActive: input.lockdownActive,
        })
      : { eligible: false, reasons: ["Promotion manager is unavailable."] };
  const verifyStatus = verifyStatusFor(input.promotion);
  return {
    verifyPass: verifyStatus === "VERIFY_PASS" ? true : verifyStatus === "pending" ? null : false,
    verifyStatus,
    fixtureCount: input.probe?.totalFixtures ?? null,
    regressions: input.probe?.regressions ?? null,
    probeStatus: input.probe?.status ?? null,
    judgeStatus: judgeStatusFor(input.promotion),
    humanApprovalRequired: true,
    eligible: eligibility.eligible,
    reasons: eligibility.reasons,
  };
}

export function buildCandidateView(input: {
  workspaceRoot: string;
  snapshots: SnapshotStore;
  candidate: CandidateChange;
  probe: ProbeRun | null;
  promotion: PromotionRecord | null;
  promotions: PromotionManager | null;
  lockdownActive: boolean;
}): CandidateView {
  const baseline = readCandidateBaseline(input.workspaceRoot, input.snapshots, input.candidate);
  return {
    candidate: input.candidate,
    diffPreview: unifiedDiffPreview(
      input.candidate.targetPath,
      baseline,
      input.candidate.candidateContent
    ),
    probe: input.probe,
    gates: buildGateView(input),
  };
}

export function buildPromotionView(input: {
  workspaceRoot: string;
  snapshots: SnapshotStore;
  promotion: PromotionRecord;
  candidate: CandidateChange | null;
  probe: ProbeRun | null;
  promotions: PromotionManager | null;
  lockdownActive: boolean;
}): PromotionView {
  const diffPreview = input.candidate
    ? unifiedDiffPreview(
        input.candidate.targetPath,
        readCandidateBaseline(input.workspaceRoot, input.snapshots, input.candidate),
        input.candidate.candidateContent
      )
    : "";
  return {
    promotion: input.promotion,
    candidate: input.candidate,
    diffPreview,
    probe: input.probe,
    gates: buildGateView({
      candidate: input.candidate,
      probe: input.probe,
      promotion: input.promotion,
      promotions: input.promotions,
      lockdownActive: input.lockdownActive,
    }),
  };
}
