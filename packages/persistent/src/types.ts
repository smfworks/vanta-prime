export type PersistentRunState =
  | "active"
  | "paused"
  | "blocked"
  | "completed"
  | "stopped"
  | "budget_exceeded"
  | "failed";

export type PersistentPauseReason =
  | "operator_paused"
  | "model_paused"
  | "gateway_restarted"
  | "user_preempted_hold"
  | "regulatory_mode_enabled";

export type PersistentBlockReason =
  | "stuck_repeated_tool_calls"
  | "stuck_no_progress"
  | "gate_needs_operator"
  | "repeated_side_effect";

export type PersistentBudgetReason =
  | "max_rounds"
  | "max_wall_clock"
  | "max_tokens"
  | "max_consecutive_errors"
  | "max_gate_failures";

export type PersistentStopReason = "operator_stopped" | "model_stopped";

export type BudgetProfile = "local" | "frontier";

export interface BudgetConfig {
  maxRounds: number;
  maxWallClockMs: number;
  maxTotalTokens: number | null;
  maxConsecutiveErrors: number;
  maxGateFailures: number;
  stuckRounds: number;
}

export interface CompletionContract {
  outcome: string;
  verification: string;
  constraints: string;
  boundaries: string;
  stopWhen: string;
}

export interface VerificationGate {
  id: string;
  command: string;
  timeoutMs: number;
  description?: string;
}

export type GateResultStatus = "passed" | "failed" | "blocked" | "error";

export interface GateResult {
  gateId: string;
  round: number;
  at: string;
  status: GateResultStatus;
  exitCode?: number;
  outputExcerpt: string;
  policyCode?: string;
}

export interface ProgressFingerprint {
  round: number;
  toolCallsHash: string;
  outputHash: string;
  ledgerSize: number;
  gatePassCount: number;
}

export type SideEffectStatus = "started" | "succeeded" | "failed" | "unknown";

export interface SideEffectEntry {
  key: string;
  toolName: string;
  argsSummary: string;
  round: number;
  at: string;
  status: SideEffectStatus;
  repeatCount: number;
}

export interface SideEffectLedger {
  entries: SideEffectEntry[];
  suppressionCounts: Record<string, number>;
}

export interface BudgetUsage {
  roundsCompleted: number;
  activeMs: number;
  activeSince: string | null;
  totalTokens: number;
  tokensEstimated: boolean;
  consecutiveErrors: number;
  gateFailures: number;
}

export type RunOrigin = "operator_console" | "human_turn";

export interface SpecialistInvocation {
  id: string;
  role: string;
  at: string;
  status: "started" | "completed" | "aborted";
  summary: string;
  tokens: number;
}

export type TaskStepStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "blocked"
  | "skipped";

export type TaskEvidenceKind =
  | "audit"
  | "snapshot"
  | "gate"
  | "ledger"
  | "subagent"
  | "file";

export interface TaskEvidenceLink {
  kind: TaskEvidenceKind;
  ref: string;
  sha256?: string;
  note?: string;
  at: string;
}

export interface TaskStep {
  id: string;
  title: string;
  status: TaskStepStatus;
  evidence: TaskEvidenceLink[];
  updatedAt: string;
  note?: string;
}

export interface TaskLedger {
  planSummary: string;
  steps: TaskStep[];
  updatedAt: string;
}

export interface RoundCheckpoint {
  round: number;
  snapshotId: string;
  createdAt: string;
  filesCaptured: number;
  label: string;
  gatePassCount: number;
}

export interface PersistentRun {
  version: 1;
  runId: string;
  sessionId: string;
  agentId: string;
  origin: RunOrigin;
  state: PersistentRunState;
  pauseReason?: PersistentPauseReason;
  blockReason?: PersistentBlockReason;
  budgetReason?: PersistentBudgetReason;
  stopReason?: PersistentStopReason;
  failureMessage?: string;
  profile: BudgetProfile;
  budget: BudgetConfig;
  usage: BudgetUsage;
  contract: CompletionContract;
  gates: VerificationGate[];
  allowUnverifiedCompletion: boolean;
  gateResults: GateResult[];
  fingerprints: ProgressFingerprint[];
  ledger: SideEffectLedger;
  pendingFinish?: { summary: string; round: number };
  /** ISO timestamp when an in-flight `persistent_wait` is due to complete. */
  waitingUntil?: string | null;
  waitReason?: string | null;
  concurrencySlots: number;
  specialistCount: number;
  recentSpecialists: SpecialistInvocation[];
  compactionCount: number;
  compactionThresholdChars: number;
  taskLedger?: TaskLedger;
  checkpoints: RoundCheckpoint[];
  createdAt: string;
  updatedAt: string;
}

export const GATE_TIMEOUT_MIN_MS = 100;
export const GATE_TIMEOUT_MAX_MS = 60_000;
export const GATE_OUTPUT_EXCERPT_MAX = 4000;
export const SIDE_EFFECT_SUMMARY_MAX = 300;
export const RUN_ID_PATTERN = /^pr_[0-9a-f]{12}$/;
export const WAIT_MIN_MS = 1_000;
export const WAIT_MAX_MS = 300_000;
export const CONCURRENCY_SLOTS_MIN = 1;
export const CONCURRENCY_SLOTS_MAX = 3;
export const COMPACTION_RECENT_TURNS = 6;
export const SPECIALIST_SUMMARY_MAX = 400;
export const SPECIALIST_HISTORY_MAX = 8;
export const TASK_NOTE_MAX = 300;
export const TASK_PLAN_SUMMARY_MAX = 1_000;
export const TASK_STEP_TITLE_MAX = 200;
export const TASK_STEPS_MAX = 40;
export const TASK_EVIDENCE_MAX = 12;

export function clampGateTimeoutMs(value: unknown): number {
  const raw =
    typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 30_000;
  return Math.min(GATE_TIMEOUT_MAX_MS, Math.max(GATE_TIMEOUT_MIN_MS, raw));
}

export function emptyLedger(): SideEffectLedger {
  return { entries: [], suppressionCounts: {} };
}

export function emptyUsage(nowIso: string): BudgetUsage {
  return {
    roundsCompleted: 0,
    activeMs: 0,
    activeSince: nowIso,
    totalTokens: 0,
    tokensEstimated: false,
    consecutiveErrors: 0,
    gateFailures: 0,
  };
}
