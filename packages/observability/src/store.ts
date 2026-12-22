import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { estimateCostUsd } from "./cost.js";
import { sanitizeAttributes } from "./sanitize.js";
import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  OBSERVABILITY_INVALID,
  OBSERVABILITY_NOT_FOUND,
  ObservabilityError,
  isSpanComponent,
  isSpanStatus,
  type EndSpanInput,
  type RecordSpanInput,
  type RunTimeline,
  type SpanComponent,
  type SpanStatus,
  type StartSpanInput,
  type TimelineListFilter,
  type TimelineSpan,
  type UsageGroup,
  type UsageRecord,
  type UsageRecordInput,
  type UsageSummary,
  type UsageSummaryFilter,
  type UsageTotals,
} from "./schema.js";

export interface ObservabilityStoreOptions {
  workspaceRoot: string;
  dbPath?: string;
}

interface SpanRow {
  span_id: string;
  run_id: string;
  parent_span_id: string | null;
  agent_id: string;
  component: string;
  operation: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  duration_ms: number | null;
  attributes_json: string;
}

interface UsageRow {
  record_id: string;
  run_id: string;
  agent_id: string;
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  estimated_cost_usd: number;
  recorded_at: string;
}

interface OpenSpan {
  spanId: string;
  runId: string;
  parentSpanId: string | null;
  agentId: string;
  component: SpanComponent;
  operation: string;
  startedAt: string;
  startedMs: number;
  attributes: Record<string, unknown>;
}

const ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ISO_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function nowIso(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function requireId(value: string, label: string): string {
  const trimmed = value.trim();
  if (!ID_REGEX.test(trimmed)) {
    throw new ObservabilityError(
      OBSERVABILITY_INVALID,
      `${label} '${value}' is invalid.`
    );
  }
  return trimmed;
}

function optionalIso(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!ISO_REGEX.test(trimmed) || Number.isNaN(Date.parse(trimmed))) {
    throw new ObservabilityError(
      OBSERVABILITY_INVALID,
      `${label} must be an ISO-8601 timestamp.`
    );
  }
  return trimmed;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIST_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new ObservabilityError(
      OBSERVABILITY_INVALID,
      "limit must be an integer >= 1."
    );
  }
  return Math.min(limit, MAX_LIST_LIMIT);
}

function tokenCount(value: number | undefined, label: string): number {
  if (value === undefined) return 0;
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new ObservabilityError(
      OBSERVABILITY_INVALID,
      `${label} must be a non-negative integer.`
    );
  }
  return value;
}

function emptyTotals(): UsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    estimatedCostUsd: 0,
    records: 0,
  };
}

function addTotals(target: UsageTotals, row: UsageRecord): void {
  target.inputTokens += row.inputTokens;
  target.outputTokens += row.outputTokens;
  target.cachedTokens += row.cachedTokens;
  target.estimatedCostUsd =
    Math.round((target.estimatedCostUsd + row.estimatedCostUsd) * 1_000_000) /
    1_000_000;
  target.records += 1;
}

function parseAttributes(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to an empty object when a stored row is unreadable.
  }
  return {};
}

function spanFromRow(row: SpanRow): TimelineSpan {
  if (!isSpanComponent(row.component) || !isSpanStatus(row.status)) {
    throw new ObservabilityError(
      OBSERVABILITY_INVALID,
      `Stored span '${row.span_id}' has an invalid component or status.`
    );
  }
  return {
    spanId: row.span_id,
    runId: row.run_id,
    parentSpanId: row.parent_span_id,
    agentId: row.agent_id,
    component: row.component,
    operation: row.operation,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? row.started_at,
    durationMs: row.duration_ms ?? 0,
    attributes: parseAttributes(row.attributes_json),
  };
}

function usageFromRow(row: UsageRow): UsageRecord {
  return {
    recordId: row.record_id,
    runId: row.run_id,
    agentId: row.agent_id,
    provider: row.provider,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedTokens: row.cached_tokens,
    estimatedCostUsd: row.estimated_cost_usd,
    recordedAt: row.recorded_at,
  };
}

export function defaultObservabilityDbPath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), "observability.db");
}

export class ObservabilityStore {
  readonly workspaceRoot: string;
  readonly dbPath: string;
  private readonly db: Database.Database;
  private readonly openSpans = new Map<string, OpenSpan>();

  constructor(options: ObservabilityStoreOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.dbPath = options.dbPath
      ? path.resolve(options.dbPath)
      : defaultObservabilityDbPath(this.workspaceRoot);
    fs.mkdirSync(this.workspaceRoot, { recursive: true });
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS timeline_spans (
        span_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        parent_span_id TEXT,
        agent_id TEXT NOT NULL,
        component TEXT NOT NULL,
        operation TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        duration_ms INTEGER,
        attributes_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_spans_run ON timeline_spans(run_id, started_at);
      CREATE INDEX IF NOT EXISTS idx_spans_agent ON timeline_spans(agent_id, started_at);
      CREATE INDEX IF NOT EXISTS idx_spans_started ON timeline_spans(started_at);

      CREATE TABLE IF NOT EXISTS usage_ledger (
        record_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        estimated_cost_usd REAL NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_run ON usage_ledger(run_id, recorded_at);
      CREATE INDEX IF NOT EXISTS idx_usage_agent ON usage_ledger(agent_id, recorded_at);
      CREATE INDEX IF NOT EXISTS idx_usage_recorded ON usage_ledger(recorded_at);
    `);
  }

  startSpan(input: StartSpanInput): { spanId: string; runId: string; startedAt: string } {
    const runId = requireId(input.runId, "runId");
    const spanId = input.spanId ? requireId(input.spanId, "spanId") : newId("span");
    if (this.openSpans.has(spanId) || this.getSpan(spanId)) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        `Span '${spanId}' already exists.`
      );
    }
    if (!isSpanComponent(input.component)) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        `Unknown span component '${String(input.component)}'.`
      );
    }
    const operation = input.operation.trim();
    if (!operation || operation.length > 128) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        "operation must be a non-empty string up to 128 characters."
      );
    }
    const parentSpanId = input.parentSpanId
      ? requireId(input.parentSpanId, "parentSpanId")
      : null;
    const agentId = requireId(input.agentId?.trim() || "operator", "agentId");
    const startedAt = optionalIso(input.startedAt, "startedAt") ?? nowIso();
    this.openSpans.set(spanId, {
      spanId,
      runId,
      parentSpanId,
      agentId,
      component: input.component,
      operation,
      startedAt,
      startedMs: Date.parse(startedAt),
      attributes: sanitizeAttributes(input.attributes),
    });
    return { spanId, runId, startedAt };
  }

  endSpan(spanId: string, input: EndSpanInput): TimelineSpan {
    const open = this.openSpans.get(spanId);
    if (!open) {
      throw new ObservabilityError(
        OBSERVABILITY_NOT_FOUND,
        `Open span '${spanId}' was not found.`
      );
    }
    if (!isSpanStatus(input.status)) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        `Unknown span status '${String(input.status)}'.`
      );
    }
    const endedAt = optionalIso(input.endedAt, "endedAt") ?? nowIso();
    const durationMs = Math.max(0, Date.parse(endedAt) - open.startedMs);
    const attributes = {
      ...open.attributes,
      ...sanitizeAttributes(input.attributes),
    };
    const span: TimelineSpan = {
      spanId: open.spanId,
      runId: open.runId,
      parentSpanId: open.parentSpanId,
      agentId: open.agentId,
      component: open.component,
      operation: open.operation,
      status: input.status,
      startedAt: open.startedAt,
      endedAt,
      durationMs,
      attributes: sanitizeAttributes(attributes),
    };
    this.insertSpan(span);
    this.openSpans.delete(spanId);
    return span;
  }

  recordSpan(input: RecordSpanInput): TimelineSpan {
    const started = this.startSpan(input);
    const endedAt = optionalIso(input.endedAt, "endedAt") ?? nowIso();
    const span = this.endSpan(started.spanId, {
      status: input.status,
      endedAt,
      attributes: input.attributes,
    });
    if (input.durationMs !== undefined) {
      if (!Number.isFinite(input.durationMs) || input.durationMs < 0) {
        throw new ObservabilityError(
          OBSERVABILITY_INVALID,
          "durationMs must be a non-negative number."
        );
      }
      const durationMs = Math.round(input.durationMs);
      this.db
        .prepare(`UPDATE timeline_spans SET duration_ms = ? WHERE span_id = ?`)
        .run(durationMs, span.spanId);
      return { ...span, durationMs };
    }
    return span;
  }

  getSpan(spanId: string): TimelineSpan | undefined {
    const row = this.db
      .prepare(`SELECT * FROM timeline_spans WHERE span_id = ?`)
      .get(spanId) as SpanRow | undefined;
    return row ? spanFromRow(row) : undefined;
  }

  listSpans(filter: TimelineListFilter = {}): TimelineSpan[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.runId) {
      clauses.push("run_id = ?");
      params.push(requireId(filter.runId, "runId"));
    }
    if (filter.agentId) {
      clauses.push("agent_id = ?");
      params.push(requireId(filter.agentId, "agentId"));
    }
    if (filter.component) {
      if (!isSpanComponent(filter.component)) {
        throw new ObservabilityError(
          OBSERVABILITY_INVALID,
          `Unknown span component '${String(filter.component)}'.`
        );
      }
      clauses.push("component = ?");
      params.push(filter.component);
    }
    if (filter.status) {
      if (!isSpanStatus(filter.status)) {
        throw new ObservabilityError(
          OBSERVABILITY_INVALID,
          `Unknown span status '${String(filter.status)}'.`
        );
      }
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const since = optionalIso(filter.since, "since");
    const until = optionalIso(filter.until, "until");
    if (since) {
      clauses.push("started_at >= ?");
      params.push(since);
    }
    if (until) {
      clauses.push("started_at <= ?");
      params.push(until);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = clampLimit(filter.limit);
    const rows = this.db
      .prepare(
        `SELECT * FROM timeline_spans ${where} ORDER BY started_at ASC, span_id ASC LIMIT ?`
      )
      .all(...params, limit) as SpanRow[];
    return rows.map(spanFromRow);
  }

  getRun(runId: string): RunTimeline {
    const id = requireId(runId, "runId");
    const spans = this.listSpans({ runId: id, limit: MAX_LIST_LIMIT });
    const usage = this.listUsage({ runId: id });
    if (spans.length === 0 && usage.length === 0) {
      throw new ObservabilityError(
        OBSERVABILITY_NOT_FOUND,
        `Run '${id}' was not found.`
      );
    }
    const totals = emptyTotals();
    for (const row of usage) addTotals(totals, row);
    return { runId: id, spans, usage, totals };
  }

  recordUsage(input: UsageRecordInput): UsageRecord {
    const runId = requireId(input.runId, "runId");
    const recordId = input.recordId
      ? requireId(input.recordId, "recordId")
      : newId("usage");
    const agentId = requireId(input.agentId?.trim() || "operator", "agentId");
    const provider = input.provider.trim();
    const model = input.model.trim();
    if (!provider || provider.length > 128) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        "provider must be a non-empty string up to 128 characters."
      );
    }
    if (!model || model.length > 128) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        "model must be a non-empty string up to 128 characters."
      );
    }
    const inputTokens = tokenCount(input.inputTokens, "inputTokens");
    const outputTokens = tokenCount(input.outputTokens, "outputTokens");
    const cachedTokens = tokenCount(input.cachedTokens, "cachedTokens");
    let estimatedCostUsd = input.estimatedCostUsd;
    if (estimatedCostUsd === undefined) {
      estimatedCostUsd = estimateCostUsd({ inputTokens, outputTokens, cachedTokens });
    } else if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) {
      throw new ObservabilityError(
        OBSERVABILITY_INVALID,
        "estimatedCostUsd must be a non-negative number."
      );
    }
    const recordedAt = optionalIso(input.recordedAt, "recordedAt") ?? nowIso();
    const record: UsageRecord = {
      recordId,
      runId,
      agentId,
      provider,
      model,
      inputTokens,
      outputTokens,
      cachedTokens,
      estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
      recordedAt,
    };
    this.db
      .prepare(
        `INSERT INTO usage_ledger (
          record_id, run_id, agent_id, provider, model,
          input_tokens, output_tokens, cached_tokens, estimated_cost_usd, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.recordId,
        record.runId,
        record.agentId,
        record.provider,
        record.model,
        record.inputTokens,
        record.outputTokens,
        record.cachedTokens,
        record.estimatedCostUsd,
        record.recordedAt
      );
    return record;
  }

  listUsage(filter: UsageSummaryFilter & { runId?: string } = {}): UsageRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.runId) {
      clauses.push("run_id = ?");
      params.push(requireId(filter.runId, "runId"));
    }
    if (filter.agentId) {
      clauses.push("agent_id = ?");
      params.push(requireId(filter.agentId, "agentId"));
    }
    if (filter.model) {
      clauses.push("model = ?");
      params.push(filter.model.trim());
    }
    if (filter.provider) {
      clauses.push("provider = ?");
      params.push(filter.provider.trim());
    }
    const since = optionalIso(filter.since, "since");
    const until = optionalIso(filter.until, "until");
    if (since) {
      clauses.push("recorded_at >= ?");
      params.push(since);
    }
    if (until) {
      clauses.push("recorded_at <= ?");
      params.push(until);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM usage_ledger ${where} ORDER BY recorded_at ASC, record_id ASC`
      )
      .all(...params) as UsageRow[];
    return rows.map(usageFromRow);
  }

  usageSummary(filter: UsageSummaryFilter = {}): UsageSummary {
    const rows = this.listUsage(filter);
    const totals = emptyTotals();
    const byAgent = new Map<string, UsageTotals>();
    const byModel = new Map<string, UsageTotals>();
    const byProvider = new Map<string, UsageTotals>();
    const bump = (map: Map<string, UsageTotals>, key: string, row: UsageRecord) => {
      const current = map.get(key) ?? emptyTotals();
      addTotals(current, row);
      map.set(key, current);
    };
    for (const row of rows) {
      addTotals(totals, row);
      bump(byAgent, row.agentId, row);
      bump(byModel, row.model, row);
      bump(byProvider, row.provider, row);
    }
    const groups = (map: Map<string, UsageTotals>): UsageGroup[] =>
      [...map.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, group]) => ({ key, ...group }));
    return {
      since: optionalIso(filter.since, "since") ?? null,
      until: optionalIso(filter.until, "until") ?? null,
      agentId: filter.agentId ? requireId(filter.agentId, "agentId") : null,
      totals,
      byAgent: groups(byAgent),
      byModel: groups(byModel),
      byProvider: groups(byProvider),
    };
  }

  close(): void {
    this.openSpans.clear();
    this.db.close();
  }

  private insertSpan(span: TimelineSpan): void {
    this.db
      .prepare(
        `INSERT INTO timeline_spans (
          span_id, run_id, parent_span_id, agent_id, component, operation,
          status, started_at, ended_at, duration_ms, attributes_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        span.spanId,
        span.runId,
        span.parentSpanId,
        span.agentId,
        span.component,
        span.operation,
        span.status,
        span.startedAt,
        span.endedAt,
        span.durationMs,
        JSON.stringify(span.attributes)
      );
  }
}
