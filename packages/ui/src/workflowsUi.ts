export type WorkflowsVcsTab = "workflows" | "worktrees";

export interface WorkflowInputSpecView {
  type?: string;
  required?: boolean;
  default?: unknown;
  description?: string;
  schema?: Record<string, unknown>;
}

export interface DiscoveredWorkflowShape {
  path: string;
  name?: string;
  version?: string;
  description?: string;
  valid: boolean;
  errors?: Array<{ code?: string; message: string; path?: string }>;
}

export interface WorkflowValidationShape {
  ok: boolean;
  workflow?: {
    name: string;
    version: string;
    description?: string;
    capabilities: string[];
    budget: { profile: string; maxSteps?: number; maxDurationMs?: number; maxTokens?: number };
    inputs?: Record<string, WorkflowInputSpecView>;
  };
  budget?: {
    profile: string;
    maxSteps: number;
    maxDurationMs: number;
    maxTokens: number;
  };
  workflowHash?: string;
  inputHash?: string;
  errors?: Array<{ code?: string; message: string; path?: string }>;
}

export interface WorkflowStepShape {
  id: string;
  name: string;
  kind: string;
  status: string;
  verifyStatus?: string;
  outputHash?: string;
}

export interface WorkflowReceiptShape {
  runId: string;
  workflowName: string;
  workflowVersion: string;
  workflowHash: string;
  inputHash: string;
  stepOutputHashes: Record<string, string>;
  outputHash: string | null;
  verificationOutcomes: Record<string, string>;
  receiptHash: string;
}

export interface WorkflowRunShape {
  runId: string;
  path: string;
  workflowName: string;
  workflowVersion: string;
  workflowHash: string;
  inputHash: string;
  state: string;
  budget: { profile: string; maxSteps: number; maxDurationMs: number; maxTokens: number };
  steps: WorkflowStepShape[];
  outputs?: Record<string, unknown>;
  outputHash?: string;
  receipt?: WorkflowReceiptShape;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface WorktreeShape {
  runId: string;
  path: string;
  branch: string;
  createdAt: string;
  headSha: string;
}

export interface WorktreeDiffShape {
  runId: string;
  branch: string;
  worktreePath: string;
  status: string;
  diffStat: string;
  unifiedDiff: string;
  commits: Array<{ sha: string; subject: string }>;
  remote: string | null;
  ref: string | null;
  headSha: string;
  previewSha256: string;
}

export function shortHash(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 16 ? `${value.slice(0, 12)}…` : value;
}

export function statusTone(status: string): "muted" | "verified" | "block" | "warn" {
  switch (status) {
    case "completed":
    case "passed":
    case "VERIFY_PASS":
    case "valid":
    case "active":
      return "verified";
    case "failed":
    case "VERIFY_FAIL":
    case "invalid":
    case "cancelled":
      return "block";
    case "running":
    case "pending":
      return "warn";
    default:
      return "muted";
  }
}

export function receiptInputSha256(run: WorkflowRunShape): string {
  return run.receipt?.inputHash ?? run.inputHash;
}

export function receiptOutputSha256(run: WorkflowRunShape): string | null {
  return run.receipt?.outputHash ?? run.outputHash ?? null;
}

export function gateStatus(run: WorkflowRunShape): string {
  const outcomes = run.receipt?.verificationOutcomes ?? {};
  const values = Object.values(outcomes);
  if (values.length === 0) {
    const stepGates = run.steps
      .map((step) => step.verifyStatus)
      .filter((value): value is string => Boolean(value));
    if (stepGates.length === 0) return run.state;
    return stepGates.every((value) => value === "VERIFY_PASS") ? "VERIFY_PASS" : "VERIFY_FAIL";
  }
  return values.every((value) => value === "VERIFY_PASS") ? "VERIFY_PASS" : "VERIFY_FAIL";
}

export function parseWorkflowInputs(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Workflow inputs must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export function worktreeStatus(worktree: WorktreeShape, runs: readonly WorkflowRunShape[]): string {
  const match = runs.find((run) => run.runId === worktree.runId);
  return match?.state ?? "active";
}

export interface WorkflowInputField {
  name: string;
  kind: "text" | "number" | "choice" | "json";
  /** Set for whole numbers, so the field steps by one. */
  integer: boolean;
  /** The workflow cannot run without a value here. */
  required: boolean;
  hint: string;
  /** Only for choices. Values are JSON, so true and "true" stay different. */
  options: Array<{ value: string; label: string }>;
}

/** One form field per declared input, following the gateway's own rules for required. */
export function workflowInputFields(
  inputs: Record<string, WorkflowInputSpecView> | undefined
): WorkflowInputField[] {
  return Object.entries(inputs ?? {}).map(([name, spec]) => {
    const choices = Array.isArray(spec.schema?.enum)
      ? spec.schema.enum
      : spec.type === "boolean"
        ? [true, false]
        : null;
    const kind = choices
      ? "choice"
      : spec.type === "number" || spec.type === "integer"
        ? "number"
        : spec.type === "string"
          ? "text"
          : "json";
    const fallback =
      spec.default === undefined ? "" : `Uses ${JSON.stringify(spec.default)} if left empty.`;
    return {
      name,
      kind,
      integer: spec.type === "integer",
      required: spec.required !== false && spec.default === undefined,
      hint: [spec.description, fallback].filter(Boolean).join(" "),
      options: (choices ?? []).map((value: unknown) => ({
        value: JSON.stringify(value),
        label: value === true ? "Yes" : value === false ? "No" : String(value),
      })),
    };
  });
}

/** Returns the inputs with one value changed. Undefined removes it, so its default applies. */
export function setWorkflowInput(raw: string, name: string, value: unknown): string {
  const inputs = parseWorkflowInputs(raw);
  if (value === undefined) delete inputs[name];
  else inputs[name] = value;
  return JSON.stringify(inputs, null, 2);
}

/** Names of required inputs that have no value yet. */
export function missingWorkflowInputs(
  fields: readonly WorkflowInputField[],
  raw: string
): string[] {
  let inputs: Record<string, unknown>;
  try {
    inputs = parseWorkflowInputs(raw);
  } catch {
    return [];
  }
  return fields
    .filter((field) => field.required && inputs[field.name] === undefined)
    .map((field) => field.name);
}
