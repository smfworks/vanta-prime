import {
  TASK_EVIDENCE_MAX,
  TASK_NOTE_MAX,
  TASK_PLAN_SUMMARY_MAX,
  TASK_STEP_TITLE_MAX,
  TASK_STEPS_MAX,
  type TaskEvidenceKind,
  type TaskEvidenceLink,
  type TaskLedger,
  type TaskStep,
  type TaskStepStatus,
} from "./types.js";

export const TASK_STEP_STATUSES: readonly TaskStepStatus[] = [
  "pending",
  "in_progress",
  "completed",
  "blocked",
  "skipped",
];

export const TASK_EVIDENCE_KINDS: readonly TaskEvidenceKind[] = [
  "audit",
  "snapshot",
  "gate",
  "ledger",
  "subagent",
  "file",
];

const STATUS_SET = new Set<string>(TASK_STEP_STATUSES);
const KIND_SET = new Set<string>(TASK_EVIDENCE_KINDS);

export interface TaskLedgerStepUpdate {
  id: string;
  title?: string;
  status?: TaskStepStatus | string;
  note?: string;
  evidence?: Array<Partial<TaskEvidenceLink> & { kind?: string; ref?: string }>;
}

export interface TaskLedgerUpdate {
  planSummary?: string;
  steps?: TaskLedgerStepUpdate[];
  at: string;
}

export function emptyTaskLedger(at: string): TaskLedger {
  return { planSummary: "", steps: [], updatedAt: at };
}

export function clipTaskText(text: string, max: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, Math.max(0, max - 1))}…`;
}

export function clipTaskNote(note: string): string {
  return clipTaskText(note, TASK_NOTE_MAX);
}

function requireStatus(value: unknown): TaskStepStatus {
  if (typeof value !== "string" || !STATUS_SET.has(value)) {
    throw new Error(
      "Task step status must be pending, in_progress, completed, blocked, or skipped."
    );
  }
  return value as TaskStepStatus;
}

function requireKind(value: unknown): TaskEvidenceKind {
  if (typeof value !== "string" || !KIND_SET.has(value)) {
    throw new Error(
      "Evidence kind must be audit, snapshot, gate, ledger, subagent, or file."
    );
  }
  return value as TaskEvidenceKind;
}

function parseEvidence(
  value: TaskLedgerStepUpdate["evidence"],
  at: string
): TaskEvidenceLink[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("evidence must be an array.");
  return value.slice(0, TASK_EVIDENCE_MAX).map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`evidence[${index}] must be an object.`);
    }
    const kind = requireKind(item.kind);
    const ref = typeof item.ref === "string" ? item.ref.trim() : "";
    if (!ref) throw new Error(`evidence[${index}].ref is required.`);
    const link: TaskEvidenceLink = {
      kind,
      ref: clipTaskText(ref, 200),
      at: typeof item.at === "string" && item.at.trim() ? item.at.trim() : at,
    };
    if (typeof item.sha256 === "string" && item.sha256.trim()) {
      link.sha256 = item.sha256.trim().slice(0, 64);
    }
    if (typeof item.note === "string" && item.note.trim()) {
      link.note = clipTaskNote(item.note);
    }
    return link;
  });
}

export function applyTaskLedgerUpdate(
  current: TaskLedger,
  update: TaskLedgerUpdate
): TaskLedger {
  const at = update.at;
  const next: TaskLedger = {
    planSummary: current.planSummary,
    steps: current.steps.map((step) => ({
      ...step,
      evidence: [...step.evidence],
    })),
    updatedAt: at,
  };
  if (typeof update.planSummary === "string") {
    next.planSummary = clipTaskText(update.planSummary, TASK_PLAN_SUMMARY_MAX);
  }
  if (update.steps !== undefined) {
    if (!Array.isArray(update.steps)) throw new Error("steps must be an array.");
    for (const raw of update.steps) {
      if (!raw || typeof raw !== "object") {
        throw new Error("Each step update must be an object.");
      }
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      if (!id) throw new Error("Each step requires an id.");
      const existingIndex = next.steps.findIndex((step) => step.id === id);
      if (existingIndex < 0 && next.steps.length >= TASK_STEPS_MAX) {
        throw new Error(`Task ledger cannot exceed ${TASK_STEPS_MAX} steps.`);
      }
      const existing = existingIndex >= 0 ? next.steps[existingIndex] : undefined;
      const titleSource =
        typeof raw.title === "string" && raw.title.trim()
          ? raw.title
          : existing?.title;
      if (!titleSource) {
        throw new Error(`Step '${id}' requires a title.`);
      }
      const status =
        raw.status !== undefined
          ? requireStatus(raw.status)
          : (existing?.status ?? "pending");
      const evidence =
        raw.evidence !== undefined
          ? [...(existing?.evidence ?? []), ...parseEvidence(raw.evidence, at)].slice(
              -TASK_EVIDENCE_MAX
            )
          : [...(existing?.evidence ?? [])];
      const step: TaskStep = {
        id: clipTaskText(id, 64),
        title: clipTaskText(titleSource, TASK_STEP_TITLE_MAX),
        status,
        evidence,
        updatedAt: at,
      };
      if (typeof raw.note === "string" && raw.note.trim()) {
        step.note = clipTaskNote(raw.note);
      } else if (existing?.note) {
        step.note = existing.note;
      }
      if (existingIndex >= 0) next.steps[existingIndex] = step;
      else next.steps.push(step);
    }
  }
  return next;
}
