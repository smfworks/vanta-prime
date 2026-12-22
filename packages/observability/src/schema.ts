export const SPAN_COMPONENTS = [
  "gateway",
  "runtime",
  "verifier",
  "workflow",
  "agent-bus",
  "channel",
  "scheduler",
  "plugin",
] as const;

export type SpanComponent = (typeof SPAN_COMPONENTS)[number];

export const SPAN_STATUSES = ["ok", "error", "denied"] as const;

export type SpanStatus = (typeof SPAN_STATUSES)[number];

export const OBSERVABILITY_INVALID = "OBSERVABILITY_INVALID";
export const OBSERVABILITY_NOT_FOUND = "OBSERVABILITY_NOT_FOUND";

export class ObservabilityError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ObservabilityError";
    this.code = code;
  }
}

export function isObservabilityError(err: unknown): err is ObservabilityError {
  return err instanceof ObservabilityError;
}

export function isSpanComponent(value: unknown): value is SpanComponent {
  return (
    typeof value === "string" &&
    (SPAN_COMPONENTS as readonly string[]).includes(value)
  );
}

export function isSpanStatus(value: unknown): value is SpanStatus {
  return (
    typeof value === "string" && (SPAN_STATUSES as readonly string[]).includes(value)
  );
}

export interface TimelineSpan {
  spanId: string;
  runId: string;
  parentSpanId: string | null;
  agentId: string;
  component: SpanComponent;
  operation: string;
  status: SpanStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  attributes: Record<string, unknown>;
}

export interface StartSpanInput {
  spanId?: string;
  runId: string;
  parentSpanId?: string | null;
  agentId?: string;
  component: SpanComponent;
  operation: string;
  startedAt?: string;
  attributes?: unknown;
}

export interface EndSpanInput {
  status: SpanStatus;
  endedAt?: string;
  attributes?: unknown;
}

export interface RecordSpanInput extends StartSpanInput {
  status: SpanStatus;
  endedAt?: string;
  durationMs?: number;
}

export interface TimelineListFilter {
  runId?: string;
  agentId?: string;
  component?: SpanComponent;
  status?: SpanStatus;
  since?: string;
  until?: string;
  limit?: number;
}

export interface UsageRecord {
  recordId: string;
  runId: string;
  agentId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
  recordedAt: string;
}

export interface UsageRecordInput {
  recordId?: string;
  runId: string;
  agentId?: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  estimatedCostUsd?: number;
  recordedAt?: string;
}

export interface UsageSummaryFilter {
  agentId?: string;
  model?: string;
  provider?: string;
  since?: string;
  until?: string;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
  records: number;
}

export interface UsageGroup extends UsageTotals {
  key: string;
}

export interface UsageSummary {
  since: string | null;
  until: string | null;
  agentId: string | null;
  totals: UsageTotals;
  byAgent: UsageGroup[];
  byModel: UsageGroup[];
  byProvider: UsageGroup[];
}

export interface RunTimeline {
  runId: string;
  spans: TimelineSpan[];
  usage: UsageRecord[];
  totals: UsageTotals;
}

export const DEFAULT_LIST_LIMIT = 200;
export const MAX_LIST_LIMIT = 500;
export const MAX_ATTRIBUTE_JSON_BYTES = 8_192;
export const MAX_ATTRIBUTE_STRING = 512;
export const MAX_ATTRIBUTE_DEPTH = 4;
export const MAX_ATTRIBUTE_KEYS = 32;

export const DEFAULT_INPUT_USD_PER_MILLION = 0.15;
export const DEFAULT_OUTPUT_USD_PER_MILLION = 0.6;
export const DEFAULT_CACHED_USD_PER_MILLION = 0.0375;
