import type { CapabilityKey } from "@vanta-prime/policy";
import type { BudgetProfile } from "@vanta-prime/persistent";

export const WORKFLOW_API_VERSION = "vanta.workflows/v1" as const;

export const WORKFLOW_INPUT_TYPES = [
  "string",
  "number",
  "integer",
  "boolean",
  "object",
  "array",
] as const;

export type WorkflowInputType = (typeof WORKFLOW_INPUT_TYPES)[number];

export const WORKFLOW_STEP_KINDS = ["echo", "hash", "fs.read", "fs.write"] as const;
export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];

export const WORKFLOW_FAILURE_POLICIES = ["fail", "retry", "skip"] as const;
export type WorkflowFailurePolicy = (typeof WORKFLOW_FAILURE_POLICIES)[number];

export type JsonSchema = boolean | JsonSchemaObject;

export interface JsonSchemaObject {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

export interface WorkflowInputSpec {
  type: WorkflowInputType;
  required?: boolean;
  default?: unknown;
  description?: string;
  schema?: JsonSchema;
}

export interface WorkflowBudgetSpec {
  profile: BudgetProfile;
  maxSteps?: number;
  maxDurationMs?: number;
  maxTokens?: number;
}

export interface ResolvedWorkflowBudget {
  profile: BudgetProfile;
  maxSteps: number;
  maxDurationMs: number;
  maxTokens: number;
}

export interface WorkflowGateEqualsCheck {
  property: string;
  equals: unknown;
}

export interface WorkflowGateSchemaCheck {
  jsonSchema: JsonSchema;
}

export type WorkflowGateCheck = WorkflowGateEqualsCheck | WorkflowGateSchemaCheck;

export interface WorkflowGateSpec {
  checks: WorkflowGateCheck[];
}

export interface WorkflowOnFailureSpec {
  policy: WorkflowFailurePolicy;
  maxRetries?: number;
}

export interface WorkflowStepSpec {
  id: string;
  name: string;
  kind: WorkflowStepKind;
  inputs: Record<string, unknown>;
  outputSchema?: JsonSchema;
  gate?: WorkflowGateSpec;
  onFailure?: WorkflowOnFailureSpec;
  requiredCapabilities?: CapabilityKey[];
}

export interface WorkflowOutputsSpec {
  schema?: JsonSchema;
  values: Record<string, unknown>;
}

export interface WorkflowSpec {
  apiVersion: typeof WORKFLOW_API_VERSION;
  name: string;
  version: string;
  description?: string;
  inputs: Record<string, WorkflowInputSpec>;
  capabilities: CapabilityKey[];
  budget: WorkflowBudgetSpec;
  steps: WorkflowStepSpec[];
  outputs: WorkflowOutputsSpec;
  /** When true, the run executes inside an isolated git worktree. */
  worktree?: boolean;
}

export type WorkflowValidationCode =
  | "INVALID_YAML"
  | "UNKNOWN_FIELD"
  | "INVALID_SPEC"
  | "INVALID_JSON_SCHEMA"
  | "UNRESOLVED_REF"
  | "CYCLIC_REF"
  | "MISSING_REQUIRED_INPUT"
  | "INVALID_INPUT"
  | "UNDECLARED_CAPABILITY"
  | "UNKNOWN_CAPABILITY"
  | "BUDGET_VIOLATION"
  | "CAPABILITY_DENIED"
  | "INTEGRITY_LOCKDOWN"
  | "UNKNOWN_KIND";

export interface WorkflowValidationIssue {
  code: WorkflowValidationCode;
  message: string;
  path?: string;
}

export interface WorkflowValidationSuccess {
  ok: true;
  workflow: WorkflowSpec;
  workflowHash: string;
  budget: ResolvedWorkflowBudget;
  resolvedInputs?: Record<string, unknown>;
  inputHash?: string;
}

export interface WorkflowValidationFailure {
  ok: false;
  errors: WorkflowValidationIssue[];
}

export type WorkflowValidationResult =
  | WorkflowValidationSuccess
  | WorkflowValidationFailure;

export type WorkflowRunState =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type WorkflowVerifyStatus = "VERIFY_PASS" | "VERIFY_FAIL";

export interface WorkflowStepRecord {
  id: string;
  name: string;
  kind: WorkflowStepKind;
  status: "pending" | "running" | "passed" | "failed" | "skipped";
  inputs: Record<string, unknown>;
  output?: unknown;
  outputHash?: string;
  verifyStatus?: WorkflowVerifyStatus;
  verifyReasons?: string[];
  attempts: number;
  error?: string;
}

export interface WorkflowRunReceipt {
  runId: string;
  workflowName: string;
  workflowVersion: string;
  workflowHash: string;
  inputHash: string;
  stepOutputHashes: Record<string, string>;
  outputHash: string | null;
  verificationOutcomes: Record<string, WorkflowVerifyStatus>;
  receiptHash: string;
}

export interface WorkflowRunRecord {
  events?: {
    version: 1;
    eventId: string;
    sequence: number;
    timestamp: string;
    botId: string;
    runId: string;
    type: string;
    payload: object;
  }[];
  botId?: string;
  workflowId?: string;
  bindingRevision?: number;
  runId: string;
  path: string;
  workflowName: string;
  workflowVersion: string;
  workflowHash: string;
  inputHash: string;
  inputs: Record<string, unknown>;
  state: WorkflowRunState;
  budget: ResolvedWorkflowBudget;
  steps: WorkflowStepRecord[];
  outputs?: Record<string, unknown>;
  outputHash?: string;
  receipt?: WorkflowRunReceipt;
  error?: string;
  tokensUsed: number;
  startedAt: string;
  finishedAt?: string;
}

export interface DiscoveredWorkflow {
  path: string;
  name?: string;
  version?: string;
  description?: string;
  valid: boolean;
  errors?: WorkflowValidationIssue[];
}
