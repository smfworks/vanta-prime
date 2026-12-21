import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditLog, CapabilityKey } from "@vanta-prime/policy";
import {
  createProposal,
  restoreSnapshot,
  type SnapshotStore,
  type Verifier,
} from "@vanta-prime/verify";
import {
  CANDIDATE_ID_PATTERN,
  validateCandidateContent,
  validateCandidateScope,
  type CandidateChange,
  type CandidateManager,
  type CandidateTargetKind,
} from "./candidates.js";
import { PROBE_ID_PATTERN, type ProbeRun } from "./probe.js";

export type PromotionStatus =
  | "pending_approval"
  | "shadow"
  | "promoted"
  | "rolled_back"
  | "rejected"
  | "no_change";

export type JudgeVerdict = "accept" | "reject";

export interface PromotionJudgeVeto {
  rejected: true;
  reason: string;
  at: string;
}

export interface PromotionShadowTelemetry {
  requiredRuns: number;
  successCount: number;
  failureCount: number;
  evidenceRefs: string[];
}

export interface PromotionRecord {
  promotionId: string;
  candidateId: string;
  probeId: string;
  targetKind: CandidateTargetKind;
  targetPath: string;
  prePromotionSnapshotId: string;
  promotedSha256: string;
  status: PromotionStatus;
  approvedBy?: string;
  approvedAt?: string;
  judgeVeto?: PromotionJudgeVeto;
  shadow: PromotionShadowTelemetry;
  rollbackReason?: string;
  rolledBackAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PromotionEligibilityOptions {
  approvedBy?: string;
  judgeVerdict?: JudgeVerdict;
  lockdownActive?: boolean;
}

export interface PromotionEligibility {
  eligible: boolean;
  reasons: string[];
}

export interface PromoteToShadowInput {
  candidateId: string;
  approvedBy: string;
  requiredShadowRuns?: number;
  judgeVerdict?: JudgeVerdict;
}

export interface RecordShadowOutcomeInput {
  promotionId: string;
  passed: boolean;
  evidenceId?: string;
  reason?: string;
}

export interface RollbackPromotionInput {
  promotionId: string;
  reason: string;
  requestedBy: string;
}

export interface RecordNoChangeInput {
  candidateId: string;
  reason: string;
}

export type ProbeLookupFn = (probeId: string) => ProbeRun | null;

export interface PromotionManagerOptions {
  workspaceRoot: string;
  candidates: CandidateManager;
  snapshots: SnapshotStore;
  verifier: Verifier;
  audit: AuditLog;
  getProbe: ProbeLookupFn;
  isLockdownActive?: () => boolean;
  onUpdated?: (record: PromotionRecord) => void;
}

export class PromotionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message.includes(code) ? message : `${code}: ${message}`);
    this.code = code;
    this.name = "PromotionError";
  }
}

export const PROMOTION_ID_PATTERN = /^prm_[a-f0-9]{12}$/;
export const PROMOTION_STATUSES: readonly PromotionStatus[] = [
  "pending_approval",
  "shadow",
  "promoted",
  "rolled_back",
  "rejected",
  "no_change",
];
export const PROMOTION_NOT_FOUND = "PROMOTION_NOT_FOUND" as const;
export const PROMOTION_INELIGIBLE = "PROMOTION_INELIGIBLE" as const;
export const PROMOTION_INTEGRITY_LOCKDOWN = "INTEGRITY_LOCKDOWN" as const;
export const PROMOTION_INVALID = "INVALID_PROMOTION" as const;
export const DEFAULT_REQUIRED_SHADOW_RUNS = 1;
export const MAX_REQUIRED_SHADOW_RUNS = 32;

const STATUS_SET = new Set<string>(PROMOTION_STATUSES);
const NON_HUMAN_APPROVERS = new Set([
  "model",
  "llm",
  "assistant",
  "agent",
  "subagent",
  "system",
  "judge",
]);
const SHA256 = /^[a-f0-9]{64}$/;

function nowIso(): string {
  return new Date().toISOString();
}

function newPromotionId(): string {
  return `prm_${crypto.randomBytes(6).toString("hex")}`;
}

function sha256Hex(value: Buffer | string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function workspaceReal(workspaceRoot: string): string {
  return fs.realpathSync(path.resolve(workspaceRoot));
}

function ensureDir(dir: string, label: string): string {
  if (fs.existsSync(dir)) {
    const stats = fs.lstatSync(dir);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new PromotionError(PROMOTION_INVALID, `${label} is not a confined directory.`);
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(dir, 0o700);
  return dir;
}

function promotionsDir(workspaceRoot: string): string {
  const root = workspaceReal(workspaceRoot);
  const improve = path.join(root, "improve");
  ensureDir(improve, "Improve store path");
  const realImprove = fs.realpathSync(improve);
  if (!isWithinRoot(root, realImprove) || realImprove !== improve) {
    throw new PromotionError(PROMOTION_INVALID, "Improve store escaped the workspace.");
  }
  const dir = path.join(realImprove, "promotions");
  ensureDir(dir, "Promotion store path");
  const real = fs.realpathSync(dir);
  if (!isWithinRoot(root, real) || real !== dir) {
    throw new PromotionError(PROMOTION_INVALID, "Promotion store escaped the workspace.");
  }
  return real;
}

function atomicWriteJson(filePath: string, record: PromotionRecord): void {
  const dir = path.dirname(filePath);
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  const body = `${JSON.stringify(record, null, 2)}\n`;
  fs.writeFileSync(tempPath, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, filePath);
  fs.chmodSync(filePath, 0o600);
}

function atomicWriteFile(target: string, content: string): void {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(
    dir,
    `.promote.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  fs.writeFileSync(temp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  fs.renameSync(temp, target);
}

function isPromotionStatus(value: string): value is PromotionStatus {
  return STATUS_SET.has(value);
}

function isHumanApprover(value: string | undefined): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !NON_HUMAN_APPROVERS.has(trimmed.toLowerCase());
}

function capabilityFor(kind: CandidateTargetKind): CapabilityKey {
  switch (kind) {
    case "skill":
    case "skill_resource":
      return "skills.selfModify";
    case "memory_note":
      return "memory.autoPersist";
    case "prompt_text":
    case "tighten_verify_check":
      return "filesystem.writeWorkspace";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function requiredShadowRuns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_REQUIRED_SHADOW_RUNS;
  if (!Number.isInteger(value) || value < 1 || value > MAX_REQUIRED_SHADOW_RUNS) {
    throw new PromotionError(
      PROMOTION_INVALID,
      `requiredShadowRuns must be an integer between 1 and ${MAX_REQUIRED_SHADOW_RUNS}.`
    );
  }
  return value;
}

function readLiveFile(workspaceRoot: string, relPath: string): string | null {
  const target = path.resolve(workspaceRoot, relPath);
  if (!isWithinRoot(workspaceRoot, target)) {
    throw new PromotionError(PROMOTION_INVALID, "Promotion target escaped the workspace.");
  }
  try {
    const stats = fs.lstatSync(target);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new PromotionError(PROMOTION_INVALID, `Refusing to promote non-file '${relPath}'.`);
    }
    return fs.readFileSync(target, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function isPromotionRecord(value: unknown): value is PromotionRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const shadow = row.shadow;
  return (
    typeof row.promotionId === "string" &&
    PROMOTION_ID_PATTERN.test(row.promotionId) &&
    typeof row.candidateId === "string" &&
    typeof row.probeId === "string" &&
    typeof row.targetKind === "string" &&
    typeof row.targetPath === "string" &&
    typeof row.prePromotionSnapshotId === "string" &&
    typeof row.promotedSha256 === "string" &&
    typeof row.status === "string" &&
    isPromotionStatus(row.status) &&
    typeof row.createdAt === "string" &&
    typeof row.updatedAt === "string" &&
    Boolean(shadow) &&
    typeof shadow === "object" &&
    !Array.isArray(shadow)
  );
}

/**
 * Deterministic promotion gate with shadow/canary rollout and SnapshotStore
 * rollback. A model judge may veto; it can never approve.
 */
export class PromotionManager {
  private readonly workspaceRoot: string;
  private readonly storeDir: string;
  private readonly candidates: CandidateManager;
  private readonly snapshots: SnapshotStore;
  private readonly verifier: Verifier;
  private readonly audit: AuditLog;
  private readonly getProbe: ProbeLookupFn;
  private readonly isLockdownActive?: () => boolean;
  private readonly onUpdated?: (record: PromotionRecord) => void;

  constructor(options: PromotionManagerOptions) {
    this.workspaceRoot = workspaceReal(options.workspaceRoot);
    this.storeDir = promotionsDir(this.workspaceRoot);
    this.candidates = options.candidates;
    this.snapshots = options.snapshots;
    this.verifier = options.verifier;
    this.audit = options.audit;
    this.getProbe = options.getProbe;
    this.isLockdownActive = options.isLockdownActive;
    this.onUpdated = options.onUpdated;
  }

  list(): PromotionRecord[] {
    const entries = fs.readdirSync(this.storeDir, { withFileTypes: true });
    const records: PromotionRecord[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
      const record = this.readRecord(entry.name.replace(/\.json$/, ""));
      if (record) records.push(record);
    }
    records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return records;
  }

  get(promotionId: string): PromotionRecord | null {
    if (!PROMOTION_ID_PATTERN.test(promotionId)) return null;
    return this.readRecord(promotionId);
  }

  evaluatePromotionEligibility(
    candidate: CandidateChange | null | undefined,
    probeRun: ProbeRun | null | undefined,
    opts: PromotionEligibilityOptions = {}
  ): PromotionEligibility {
    const reasons: string[] = [];
    const locked = opts.lockdownActive ?? this.isLockdownActive?.() ?? false;
    if (locked) {
      reasons.push("INTEGRITY_LOCKDOWN: promotion is blocked.");
    }
    if (!candidate) {
      reasons.push("Candidate is missing.");
      return { eligible: false, reasons };
    }
    const scope = validateCandidateScope(candidate.targetKind, candidate.targetPath);
    if (!scope.ok) {
      reasons.push(scope.reason ?? "Candidate scope is not allowlisted.");
    }
    if (candidate.status !== "probed") {
      reasons.push("Candidate has not passed a linked probe.");
    }
    if (!candidate.probeId || !PROBE_ID_PATTERN.test(candidate.probeId)) {
      reasons.push("Candidate is missing a linked ProbeRun.");
    }
    if (!probeRun) {
      reasons.push("Linked ProbeRun is missing.");
    } else {
      if (candidate.probeId && probeRun.probeId !== candidate.probeId) {
        reasons.push("ProbeRun does not match the candidate probe id.");
      }
      if (probeRun.status !== "passed") {
        reasons.push(`ProbeRun status is '${probeRun.status}', not 'passed'.`);
      }
      if (probeRun.regressions > 0) {
        reasons.push(`ProbeRun recorded ${probeRun.regressions} regression(s).`);
      }
      if (probeRun.candidatePassCount < probeRun.baselinePassCount) {
        reasons.push("ProbeRun candidatePassCount is below baselinePassCount.");
      }
    }
    if (opts.judgeVerdict === "reject") {
      reasons.push("Optional model judge vetoed the promotion.");
    }
    if (!isHumanApprover(opts.approvedBy)) {
      reasons.push("Human/operator approval (approvedBy) is required.");
    }
    return { eligible: reasons.length === 0, reasons };
  }

  async promoteToShadow(input: PromoteToShadowInput): Promise<PromotionRecord> {
    this.assertNotLockdown("promotion");
    const candidate = this.requireCandidate(input.candidateId);
    const probeRun = candidate.probeId ? this.getProbe(candidate.probeId) : null;
    const eligibility = this.evaluatePromotionEligibility(candidate, probeRun, {
      approvedBy: input.approvedBy,
      judgeVerdict: input.judgeVerdict,
    });
    if (!eligibility.eligible) {
      throw new PromotionError(PROMOTION_INELIGIBLE, eligibility.reasons.join(" "));
    }
    this.assertNoActivePromotion(candidate.candidateId, candidate.targetPath);

    const verify = await this.runSelfModifyGate(candidate, input.approvedBy);
    if (verify !== "VERIFY_PASS") {
      throw new PromotionError(PROMOTION_INELIGIBLE, "Self-modify gate did not return VERIFY_PASS.");
    }

    const beforeContent = readLiveFile(this.workspaceRoot, candidate.targetPath);
    const snapshot = this.snapshots.takeSnapshot({
      path: candidate.targetPath,
      beforeContent,
      afterContent: candidate.candidateContent,
      sessionId: "gateway",
      agentId: input.approvedBy.trim(),
      toolName: "improve.promotions.promote",
      proposalId: candidate.candidateId,
    });

    const now = nowIso();
    const record: PromotionRecord = {
      promotionId: newPromotionId(),
      candidateId: candidate.candidateId,
      probeId: candidate.probeId!,
      targetKind: candidate.targetKind,
      targetPath: candidate.targetPath,
      prePromotionSnapshotId: snapshot.id,
      promotedSha256: candidate.candidateSha256,
      status: "pending_approval",
      approvedBy: input.approvedBy.trim(),
      approvedAt: now,
      shadow: {
        requiredRuns: requiredShadowRuns(input.requiredShadowRuns),
        successCount: 0,
        failureCount: 0,
        evidenceRefs: [],
      },
      createdAt: now,
      updatedAt: now,
    };
    this.writeRecord(record);

    this.writeLiveCandidate(candidate);
    const postCheck = await this.verifier.postCheck({
      path: candidate.targetPath,
      workspaceRoot: this.workspaceRoot,
      sessionId: "gateway",
      agentId: input.approvedBy.trim(),
      toolName: "improve.promotions.promote",
      expectedSha256: candidate.candidateSha256,
    });
    if (!postCheck.ok) {
      return this.autoRollback(
        record,
        postCheck.summary || "Verifier.postCheck failed after promotion write."
      );
    }

    const live = readLiveFile(this.workspaceRoot, candidate.targetPath);
    if (live === null || sha256Hex(live) !== candidate.candidateSha256) {
      return this.autoRollback(record, "Promoted file digest did not match the candidate.");
    }

    const shadowed: PromotionRecord = {
      ...record,
      status: "shadow",
      updatedAt: nowIso(),
    };
    this.writeRecord(shadowed);
    this.emitAudit("IMPROVE_PROMOTED_SHADOW", shadowed, "allow", {
      promotionId: shadowed.promotionId,
      candidateId: shadowed.candidateId,
      probeId: shadowed.probeId,
      prePromotionSnapshotId: shadowed.prePromotionSnapshotId,
      promotedSha256: shadowed.promotedSha256,
      approvedBy: shadowed.approvedBy ?? null,
    });
    this.onUpdated?.(shadowed);
    return shadowed;
  }

  async recordShadowOutcome(input: RecordShadowOutcomeInput): Promise<PromotionRecord> {
    this.assertNotLockdown("shadow outcome");
    const current = this.requireRecord(input.promotionId);
    if (current.status !== "shadow") {
      throw new PromotionError(
        PROMOTION_INVALID,
        `Promotion '${input.promotionId}' is not in shadow mode.`
      );
    }
    const evidenceRefs = [...current.shadow.evidenceRefs];
    if (typeof input.evidenceId === "string" && input.evidenceId.trim()) {
      evidenceRefs.push(input.evidenceId.trim());
    }

    if (input.passed !== true) {
      const failed: PromotionRecord = {
        ...current,
        shadow: {
          ...current.shadow,
          failureCount: current.shadow.failureCount + 1,
          evidenceRefs,
        },
        updatedAt: nowIso(),
      };
      this.writeRecord(failed);
      return this.autoRollback(
        failed,
        input.reason?.trim() || "Shadow run recorded a regression.",
        input.evidenceId
      );
    }

    const successCount = current.shadow.successCount + 1;
    const next: PromotionRecord = {
      ...current,
      shadow: {
        ...current.shadow,
        successCount,
        evidenceRefs,
      },
      updatedAt: nowIso(),
    };
    if (successCount >= current.shadow.requiredRuns && next.shadow.failureCount === 0) {
      next.status = "promoted";
      this.writeRecord(next);
      this.emitAudit("IMPROVE_PROMOTION_FINALIZED", next, "allow", {
        promotionId: next.promotionId,
        candidateId: next.candidateId,
        probeId: next.probeId,
        prePromotionSnapshotId: next.prePromotionSnapshotId,
        promotedSha256: next.promotedSha256,
        successCount,
      });
      this.onUpdated?.(next);
      return next;
    }
    this.writeRecord(next);
    this.onUpdated?.(next);
    return next;
  }

  async rollback(input: RollbackPromotionInput): Promise<PromotionRecord> {
    const current = this.requireRecord(input.promotionId);
    if (current.status !== "shadow" && current.status !== "promoted") {
      throw new PromotionError(
        PROMOTION_INVALID,
        `Promotion '${input.promotionId}' cannot be rolled back from '${current.status}'.`
      );
    }
    if (!isHumanApprover(input.requestedBy)) {
      throw new PromotionError(PROMOTION_INVALID, "Manual rollback requires a human/operator requestedBy.");
    }
    await this.restoreBaseline(current);
    const rolled: PromotionRecord = {
      ...current,
      status: "rolled_back",
      rollbackReason: input.reason.trim() || "manual operator rollback",
      rolledBackAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.writeRecord(rolled);
    this.emitAudit("IMPROVE_MANUAL_ROLLBACK", rolled, "allow", {
      promotionId: rolled.promotionId,
      prePromotionSnapshotId: rolled.prePromotionSnapshotId,
      reason: rolled.rollbackReason,
      requestedBy: input.requestedBy.trim(),
    });
    this.onUpdated?.(rolled);
    return rolled;
  }

  recordNoChange(input: RecordNoChangeInput): PromotionRecord {
    this.assertNotLockdown("no-change decision");
    const candidate = this.requireCandidate(input.candidateId);
    const before = readLiveFile(this.workspaceRoot, candidate.targetPath);
    const snapshot = this.snapshots.takeSnapshot({
      path: candidate.targetPath,
      beforeContent: before,
      afterContent: before,
      sessionId: "gateway",
      agentId: "operator",
      toolName: "improve.promotions.noChange",
      proposalId: candidate.candidateId,
    });
    const now = nowIso();
    const record: PromotionRecord = {
      promotionId: newPromotionId(),
      candidateId: candidate.candidateId,
      probeId: candidate.probeId ?? "",
      targetKind: candidate.targetKind,
      targetPath: candidate.targetPath,
      prePromotionSnapshotId: snapshot.id,
      promotedSha256: before === null ? "0".repeat(64) : sha256Hex(before),
      status: "no_change",
      shadow: {
        requiredRuns: DEFAULT_REQUIRED_SHADOW_RUNS,
        successCount: 0,
        failureCount: 0,
        evidenceRefs: [],
      },
      rollbackReason: input.reason.trim() || "no change",
      createdAt: now,
      updatedAt: now,
    };
    if (!SHA256.test(record.promotedSha256)) {
      record.promotedSha256 = sha256Hex(before ?? "");
    }
    this.writeRecord(record);
    const after = readLiveFile(this.workspaceRoot, candidate.targetPath);
    if (after !== before) {
      throw new PromotionError(PROMOTION_INVALID, "No-change decision mutated the trusted baseline.");
    }
    this.emitAudit("IMPROVE_PROMOTION_NO_CHANGE", record, "allow", {
      promotionId: record.promotionId,
      candidateId: record.candidateId,
      reason: record.rollbackReason,
    });
    this.onUpdated?.(record);
    return record;
  }

  private async runSelfModifyGate(
    candidate: CandidateChange,
    approvedBy: string
  ): Promise<"VERIFY_PASS" | "VERIFY_FAIL"> {
    const contentErrors = validateCandidateContent({
      targetKind: candidate.targetKind,
      targetPath: candidate.targetPath,
      content: candidate.candidateContent,
      tightenCheck: candidate.tightenCheck,
      priorProseFailureCount: candidate.priorProseFailureCount,
    });
    if (contentErrors.length > 0) return "VERIFY_FAIL";

    const capability = capabilityFor(candidate.targetKind);
    const proposal = createProposal({
      sessionId: "gateway",
      origin: approvedBy.trim(),
      toolName: "improve.promotions.promote",
      args: {
        candidateId: candidate.candidateId,
        path: candidate.targetPath,
        content: candidate.candidateContent,
        candidateSha256: candidate.candidateSha256,
      },
    });
    this.verifier.persistProposal(proposal);
    const verdict = await this.verifier.verify(
      proposal,
      {
        name: "improve.promotions.promote",
        requiredCapability: capability,
        verify(args) {
          if (typeof args.path !== "string" || typeof args.content !== "string") {
            return { passed: false, reason: "Promotion args must include path and content." };
          }
          if (typeof args.candidateSha256 !== "string" || !SHA256.test(args.candidateSha256)) {
            return { passed: false, reason: "Promotion args must include a candidate digest." };
          }
          return { passed: true };
        },
      },
      {
        sessionId: "gateway",
        agentId: approvedBy.trim(),
        origin: approvedBy.trim(),
        workspaceRoot: this.workspaceRoot,
        backend: "local",
        requiredCapability: capability,
        approvalSatisfied: true,
      }
    );
    return verdict.status === "pass" ? "VERIFY_PASS" : "VERIFY_FAIL";
  }

  private writeLiveCandidate(candidate: CandidateChange): void {
    const scope = validateCandidateScope(candidate.targetKind, candidate.targetPath);
    if (!scope.ok) {
      throw new PromotionError(PROMOTION_INELIGIBLE, scope.reason ?? "Candidate scope is not allowlisted.");
    }
    const target = path.resolve(this.workspaceRoot, candidate.targetPath);
    if (!isWithinRoot(this.workspaceRoot, target)) {
      throw new PromotionError(PROMOTION_INVALID, "Promotion target escaped the workspace.");
    }
    atomicWriteFile(target, candidate.candidateContent);
  }

  private async autoRollback(
    record: PromotionRecord,
    reason: string,
    evidenceId?: string
  ): Promise<PromotionRecord> {
    await this.restoreBaseline(record);
    const rolled: PromotionRecord = {
      ...record,
      status: "rolled_back",
      rollbackReason: reason,
      rolledBackAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.writeRecord(rolled);
    this.emitAudit("IMPROVE_AUTO_ROLLBACK", rolled, "block", {
      promotionId: rolled.promotionId,
      prePromotionSnapshotId: rolled.prePromotionSnapshotId,
      reason,
      evidenceId: evidenceId ?? null,
    });
    this.onUpdated?.(rolled);
    return rolled;
  }

  private async restoreBaseline(record: PromotionRecord): Promise<void> {
    const restored = await restoreSnapshot(record.prePromotionSnapshotId, {
      workspaceRoot: this.workspaceRoot,
      auditLog: this.audit,
      sessionId: "gateway",
      agentId: "operator",
    });
    if (!restored.restored) {
      throw new PromotionError(restored.code, restored.reason);
    }
  }

  private assertNotLockdown(action: string): void {
    if (this.isLockdownActive?.()) {
      throw new PromotionError(
        PROMOTION_INTEGRITY_LOCKDOWN,
        `INTEGRITY_LOCKDOWN: ${action} refused.`
      );
    }
  }

  private assertNoActivePromotion(candidateId: string, targetPath: string): void {
    const active = this.list().find(
      (record) =>
        (record.status === "shadow" || record.status === "promoted" || record.status === "pending_approval") &&
        (record.candidateId === candidateId || record.targetPath === targetPath)
    );
    if (active) {
      throw new PromotionError(
        PROMOTION_INVALID,
        `An active promotion '${active.promotionId}' already covers this candidate or path.`
      );
    }
  }

  private requireCandidate(candidateId: string): CandidateChange {
    if (!CANDIDATE_ID_PATTERN.test(candidateId)) {
      throw new PromotionError(PROMOTION_INVALID, `Invalid candidate id '${candidateId}'.`);
    }
    const candidate = this.candidates.get(candidateId);
    if (!candidate) {
      throw new PromotionError(PROMOTION_INVALID, `Unknown candidate '${candidateId}'.`);
    }
    return candidate;
  }

  private requireRecord(promotionId: string): PromotionRecord {
    const record = this.get(promotionId);
    if (!record) {
      throw new PromotionError(PROMOTION_NOT_FOUND, `Unknown promotion '${promotionId}'.`);
    }
    return record;
  }

  private recordPath(promotionId: string): string {
    const filePath = path.join(this.storeDir, `${promotionId}.json`);
    if (!isWithinRoot(this.storeDir, filePath)) {
      throw new PromotionError(PROMOTION_INVALID, "Promotion path escaped the store.");
    }
    return filePath;
  }

  private readRecord(promotionId: string): PromotionRecord | null {
    if (!PROMOTION_ID_PATTERN.test(promotionId)) return null;
    try {
      const raw = fs.readFileSync(this.recordPath(promotionId), "utf8");
      const parsed = JSON.parse(raw) as unknown;
      return isPromotionRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private writeRecord(record: PromotionRecord): void {
    atomicWriteJson(this.recordPath(record.promotionId), record);
  }

  private emitAudit(
    code: string,
    record: PromotionRecord,
    outcome: "allow" | "block",
    details: Record<string, unknown>
  ): void {
    this.audit.append({
      sessionId: "gateway",
      agentId: record.approvedBy ?? "operator",
      toolName: "improve.promotions",
      hookId: "improve",
      outcome,
      code,
      reason: JSON.stringify({
        promotionId: record.promotionId,
        candidateId: record.candidateId,
        status: record.status,
        ...details,
      }),
    });
  }
}
