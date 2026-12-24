import crypto from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { Cron } from "croner";
import type { AuditLog, PolicyEngine, ValidatedSource } from "@vanta-prime/policy";
import {
  REGULATORY_CITATION_FAILED,
  verifyScheduledCitations,
} from "./citations.js";
import {
  clampCatchUpRuns,
  enumerateMissedSlots,
  isMissedRunPolicy,
  planMissedRuns,
  DEFAULT_MAX_CATCH_UP_RUNS,
  type MissedRunPolicy,
} from "./missed.js";

export {
  REGULATORY_CITATION_FAILED,
  verifyScheduledCitations,
} from "./citations.js";
export {
  DEFAULT_MAX_CATCH_UP_RUNS,
  MAX_CATCH_UP_RUNS_CEILING,
  isMissedRunPolicy,
  type MissedRunPolicy,
} from "./missed.js";

export const SCHEDULER_MISSED_RUN = "SCHEDULER_MISSED_RUN";
export const SCHEDULER_RUN_COMPLETE = "SCHEDULER_RUN_COMPLETE";
export const SCHEDULER_DELIVERY_RECEIPT = "SCHEDULER_DELIVERY_RECEIPT";
export const SCHEDULER_LOCKDOWN_BLOCKED = "SCHEDULER_LOCKDOWN_BLOCKED";

export const RUN_STATUSES = [
  "succeeded",
  "failed",
  "skipped_missed",
  "blocked_lockdown",
  "blocked_policy",
] as const;
export type SchedulerRunStatus = (typeof RUN_STATUSES)[number];

export interface ScheduledDeliveryTarget {
  channelId: string;
  recipient: string;
}

export interface CronJobRecord {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  prompt: string;
  regulatoryMode: boolean;
  targetChannel: string;
  targetRecipient?: string;
  deliverTo?: ScheduledDeliveryTarget;
  missedRunPolicy: MissedRunPolicy;
  maxCatchUpRuns: number;
  enabled: boolean;
  lastScheduledAt?: string;
  lastRunAt?: string;
  lastStatus?: string;
  /** Only on listed jobs, while their timer is armed. */
  nextRunAt?: string;
}

export interface SchedulerRunRecord {
  runId: string;
  jobId: string;
  scheduledFor: string;
  startedAt?: string;
  finishedAt?: string;
  status: SchedulerRunStatus;
  missedCount: number;
  regulatoryMode: boolean;
  citationCount: number;
  outputSha256?: string;
  channelId?: string;
  recipient?: string;
  deliveryReceiptId?: string;
  auditEntryHash?: string;
  error?: string;
}

export interface SchedulerReceiptRecord {
  receiptId: string;
  runId: string;
  jobId: string;
  channelId: string;
  recipient: string;
  host: string;
  outputSha256: string;
  deliveredAt: string;
  auditEntryHash?: string;
  httpStatus?: number;
  channelReceiptId?: string;
}

export interface ScheduledDeliveryInfo {
  receiptId?: string;
  host?: string;
  httpStatus?: number;
  messageSha256?: string;
}

export type JobExecutor = (job: CronJobRecord) => Promise<string>;
export type ChannelDeliverer = (
  channel: string,
  message: string,
  recipient?: string
) => Promise<void | ScheduledDeliveryInfo>;

export interface SchedulerApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
  agentId?: string;
  sessionId?: string;
  backend?: "local" | "docker" | "ssh";
}

export interface SchedulerGateContext {
  agentId?: string;
  sessionId?: string;
  regulatoryMode?: boolean;
  /** Runtime already evaluated the tool call and any operator approval. */
  skipPolicy?: boolean;
}

export type SchedulerApprovalResolver = (
  req: SchedulerApprovalRequest
) => Promise<boolean>;

export interface RunHistoryFilter {
  jobId?: string;
  status?: SchedulerRunStatus;
  limit?: number;
}

export interface MissedJobInspection {
  jobId: string;
  policy: MissedRunPolicy;
  maxCatchUpRuns: number;
  lastScheduledAt?: string;
  lastRunAt?: string;
  missedCount: number;
  truncated: boolean;
  execute: string[];
  skip: string[];
  baselineMissing: boolean;
}

export interface MissedReconcileJob {
  jobId: string;
  missedCount: number;
  executed: number;
  skipped: number;
  blockedLockdown: boolean;
}

export interface TriggerResult {
  executed: boolean;
  delivered: boolean;
  output?: string;
  blockedReason?: string;
  runId?: string;
  status?: SchedulerRunStatus;
  receiptId?: string;
}

export interface SchedulerOptions {
  dbPath?: string;
  approval?: SchedulerApprovalResolver;
  audit?: AuditLog;
  now?: () => Date;
  isLockdownActive?: () => boolean;
  getValidatedSources?: () => readonly ValidatedSource[];
  failClosedOnNoSources?: boolean;
  regulatoryFloor?: () => boolean;
}

const DIRECT_CHANNELS = new Set(["web", "ui", "console"]);

interface CronRow {
  id: string;
  name: string;
  cron_expr: string;
  timezone: string;
  prompt: string;
  regulatory_mode: number;
  target_channel: string;
  target_recipient: string | null;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  missed_run_policy: string | null;
  max_catch_up_runs: number | null;
  last_scheduled_at: string | null;
}

interface RunRow {
  run_id: string;
  job_id: string;
  scheduled_for: string;
  started_at: string | null;
  finished_at: string | null;
  status: SchedulerRunStatus;
  missed_count: number;
  regulatory_mode: number;
  citation_count: number;
  output_sha256: string | null;
  channel_id: string | null;
  recipient: string | null;
  delivery_receipt_id: string | null;
  audit_entry_hash: string | null;
  error: string | null;
}

interface ReceiptRow {
  receipt_id: string;
  run_id: string;
  job_id: string;
  channel_id: string;
  recipient: string;
  host: string;
  output_sha256: string;
  delivered_at: string;
  audit_entry_hash: string | null;
  http_status: number | null;
  channel_receipt_id: string | null;
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function isRunStatus(value: string): value is SchedulerRunStatus {
  return (RUN_STATUSES as readonly string[]).includes(value);
}

function rowToJob(r: CronRow): CronJobRecord {
  const policy: MissedRunPolicy = isMissedRunPolicy(r.missed_run_policy)
    ? r.missed_run_policy
    : "skip";
  const targetRecipient = r.target_recipient ?? undefined;
  const external = !DIRECT_CHANNELS.has(r.target_channel) && Boolean(targetRecipient);
  return {
    id: r.id,
    name: r.name,
    cronExpr: r.cron_expr,
    timezone: r.timezone,
    prompt: r.prompt,
    regulatoryMode: r.regulatory_mode === 1,
    targetChannel: r.target_channel,
    targetRecipient,
    deliverTo: external
      ? { channelId: r.target_channel, recipient: targetRecipient! }
      : undefined,
    missedRunPolicy: policy,
    maxCatchUpRuns:
      typeof r.max_catch_up_runs === "number" && r.max_catch_up_runs > 0
        ? r.max_catch_up_runs
        : DEFAULT_MAX_CATCH_UP_RUNS,
    enabled: r.enabled === 1,
    lastScheduledAt: r.last_scheduled_at ?? undefined,
    lastRunAt: r.last_run_at ?? undefined,
    lastStatus: r.last_status ?? undefined,
  };
}

function rowToRun(r: RunRow): SchedulerRunRecord {
  return {
    runId: r.run_id,
    jobId: r.job_id,
    scheduledFor: r.scheduled_for,
    startedAt: r.started_at ?? undefined,
    finishedAt: r.finished_at ?? undefined,
    status: r.status,
    missedCount: r.missed_count,
    regulatoryMode: r.regulatory_mode === 1,
    citationCount: r.citation_count,
    outputSha256: r.output_sha256 ?? undefined,
    channelId: r.channel_id ?? undefined,
    recipient: r.recipient ?? undefined,
    deliveryReceiptId: r.delivery_receipt_id ?? undefined,
    auditEntryHash: r.audit_entry_hash ?? undefined,
    error: r.error ?? undefined,
  };
}

function rowToReceipt(r: ReceiptRow): SchedulerReceiptRecord {
  return {
    receiptId: r.receipt_id,
    runId: r.run_id,
    jobId: r.job_id,
    channelId: r.channel_id,
    recipient: r.recipient,
    host: r.host,
    outputSha256: r.output_sha256,
    deliveredAt: r.delivered_at,
    auditEntryHash: r.audit_entry_hash ?? undefined,
    httpStatus: r.http_status ?? undefined,
    channelReceiptId: r.channel_receipt_id ?? undefined,
  };
}

function jobLastStatus(status: SchedulerRunStatus): string {
  switch (status) {
    case "succeeded":
      return "ok";
    case "failed":
      return "error";
    case "skipped_missed":
      return "skipped_missed";
    case "blocked_lockdown":
      return "blocked_lockdown";
    case "blocked_policy":
      return "blocked_policy";
    default: {
      const neverStatus: never = status;
      return neverStatus;
    }
  }
}

/**
 * Persistent cron scheduler. Jobs live in SQLite (cron_jobs), execute inside
 * the Gateway daemon, and route output to a registered channel. Create, edit
 * (enable/disable), delete, and manual trigger are gated by scheduler.cronWrite;
 * delivery to external channels is gated by channels.externalSend.
 * Missed slots, run history, and delivery receipts are durable and bound into
 * the hash-chained audit log.
 */
export class CronScheduler {
  private readonly db: Database.Database;
  private timers = new Map<string, Cron>();
  private readonly approval?: SchedulerApprovalResolver;
  private readonly audit?: AuditLog;
  private readonly nowFn: () => Date;
  private readonly isLockdownActive?: () => boolean;
  private readonly getValidatedSources?: () => readonly ValidatedSource[];
  private readonly failClosedOnNoSources: boolean;
  private readonly regulatoryFloor?: () => boolean;
  private readonly tails = new Map<string, Promise<void>>();
  private readonly lockdownLogged = new Map<string, string>();
  private bootstrapped = false;
  private stopped = true;
  private closed = false;

  constructor(
    workspaceRoot: string,
    private readonly policy: PolicyEngine,
    private readonly executeJob: JobExecutor,
    private readonly deliverToChannel: ChannelDeliverer,
    options: SchedulerOptions = {}
  ) {
    this.db = new Database(
      options.dbPath ?? path.resolve(workspaceRoot, "vanta.db")
    );
    this.db.pragma("journal_mode = WAL");
    this.approval = options.approval;
    this.audit = options.audit;
    this.nowFn = options.now ?? (() => new Date());
    this.isLockdownActive = options.isLockdownActive;
    this.getValidatedSources = options.getValidatedSources;
    this.failClosedOnNoSources = options.failClosedOnNoSources ?? true;
    this.regulatoryFloor = options.regulatoryFloor;
    this.initSchema();
  }

  private now(): Date {
    return this.nowFn();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cron_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cron_expr TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        prompt TEXT NOT NULL,
        regulatory_mode INTEGER NOT NULL DEFAULT 0,
        target_channel TEXT NOT NULL DEFAULT 'web',
        target_recipient TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT,
        missed_run_policy TEXT NOT NULL DEFAULT 'skip',
        max_catch_up_runs INTEGER NOT NULL DEFAULT 3,
        last_scheduled_at TEXT
      );
      CREATE TABLE IF NOT EXISTS scheduler_runs (
        run_id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        scheduled_for TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        status TEXT NOT NULL,
        missed_count INTEGER NOT NULL DEFAULT 0,
        regulatory_mode INTEGER NOT NULL DEFAULT 0,
        citation_count INTEGER NOT NULL DEFAULT 0,
        output_sha256 TEXT,
        channel_id TEXT,
        recipient TEXT,
        delivery_receipt_id TEXT,
        audit_entry_hash TEXT,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_scheduler_runs_job
        ON scheduler_runs(job_id, finished_at);
      CREATE TABLE IF NOT EXISTS scheduler_receipts (
        receipt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        recipient TEXT NOT NULL,
        host TEXT NOT NULL,
        output_sha256 TEXT NOT NULL,
        delivered_at TEXT NOT NULL,
        audit_entry_hash TEXT,
        http_status INTEGER,
        channel_receipt_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_scheduler_receipts_job
        ON scheduler_receipts(job_id, delivered_at);
    `);
    this.ensureColumn("cron_jobs", "missed_run_policy", "TEXT NOT NULL DEFAULT 'skip'");
    this.ensureColumn("cron_jobs", "max_catch_up_runs", "INTEGER NOT NULL DEFAULT 3");
    this.ensureColumn("cron_jobs", "last_scheduled_at", "TEXT");
  }

  private ensureColumn(table: string, column: string, ddl: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>;
    if (!columns.some((item) => item.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }

  listJobs(): CronJobRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM cron_jobs ORDER BY id ASC")
      .all() as CronRow[];
    return rows.map((row) => {
      const next = this.timers.get(row.id)?.nextRun();
      return { ...rowToJob(row), ...(next ? { nextRunAt: next.toISOString() } : {}) };
    });
  }

  getJob(id: string): CronJobRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM cron_jobs WHERE id = ?")
      .get(id) as CronRow | undefined;
    return row ? rowToJob(row) : undefined;
  }

  listRuns(filter: RunHistoryFilter = {}): SchedulerRunRecord[] {
    if (filter.status !== undefined && !isRunStatus(filter.status)) {
      throw new Error(`Unknown run status '${filter.status}'.`);
    }
    const limit = Math.max(1, Math.min(500, Math.floor(filter.limit ?? 50)));
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduler_runs
         WHERE (? IS NULL OR job_id = ?)
           AND (? IS NULL OR status = ?)
         ORDER BY finished_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(
        filter.jobId ?? null,
        filter.jobId ?? null,
        filter.status ?? null,
        filter.status ?? null,
        limit
      ) as RunRow[];
    return rows.map(rowToRun);
  }

  listReceipts(filter: { jobId?: string; limit?: number } = {}): SchedulerReceiptRecord[] {
    const limit = Math.max(1, Math.min(500, Math.floor(filter.limit ?? 50)));
    const rows = this.db
      .prepare(
        `SELECT * FROM scheduler_receipts
         WHERE (? IS NULL OR job_id = ?)
         ORDER BY delivered_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(filter.jobId ?? null, filter.jobId ?? null, limit) as ReceiptRow[];
    return rows.map(rowToReceipt);
  }

  getReceipt(receiptId: string): SchedulerReceiptRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM scheduler_receipts WHERE receipt_id = ?")
      .get(receiptId) as ReceiptRow | undefined;
    return row ? rowToReceipt(row) : undefined;
  }

  inspectMissed(jobId?: string): MissedJobInspection[] {
    const jobs = this.jobsFor(jobId).filter((job) => job.enabled);
    return jobs.map((job) => this.inspectJob(job));
  }

  async reconcileMissed(jobId?: string): Promise<{ jobs: MissedReconcileJob[] }> {
    const jobs = this.jobsFor(jobId).filter((job) => job.enabled);
    const reports: MissedReconcileJob[] = [];
    for (const job of jobs) {
      reports.push(await this.reconcileJob(job.id));
    }
    return { jobs: reports };
  }

  private jobsFor(jobId?: string): CronJobRecord[] {
    if (!jobId) return this.listJobs();
    const job = this.getJob(jobId);
    return job ? [job] : [];
  }

  private inspectJob(job: CronJobRecord): MissedJobInspection {
    if (!job.lastScheduledAt) {
      return {
        jobId: job.id,
        policy: job.missedRunPolicy,
        maxCatchUpRuns: job.maxCatchUpRuns,
        lastScheduledAt: job.lastScheduledAt,
        lastRunAt: job.lastRunAt,
        missedCount: 0,
        truncated: false,
        execute: [],
        skip: [],
        baselineMissing: true,
      };
    }
    const { slots, truncated } = enumerateMissedSlots(
      job.cronExpr,
      job.timezone,
      new Date(job.lastScheduledAt),
      this.now()
    );
    const plan = planMissedRuns(
      slots,
      job.missedRunPolicy,
      job.maxCatchUpRuns,
      truncated
    );
    return {
      jobId: job.id,
      policy: job.missedRunPolicy,
      maxCatchUpRuns: job.maxCatchUpRuns,
      lastScheduledAt: job.lastScheduledAt,
      lastRunAt: job.lastRunAt,
      missedCount: plan.missedCount,
      truncated: plan.truncated,
      execute: plan.execute.map((slot) => slot.toISOString()),
      skip: plan.skip.map((slot) => slot.toISOString()),
      baselineMissing: false,
    };
  }

  private async reconcileJob(jobId: string): Promise<MissedReconcileJob> {
    let executed = 0;
    let skipped = 0;
    let blockedLockdown = false;
    let missedCount = 0;
    await this.withJob(jobId, async () => {
      const job = this.getJob(jobId);
      if (!job || !job.enabled) return;
      const outcome = await this.accountMissed(job, this.now());
      executed = outcome.executed;
      skipped = outcome.skipped;
      blockedLockdown = outcome.blockedLockdown;
      missedCount = outcome.missedCount;
    });
    return { jobId, missedCount, executed, skipped, blockedLockdown };
  }

  private async gate(
    ctx: {
      agentId: string;
      sessionId: string;
      toolName: string;
      requiredCapability: "scheduler.cronWrite" | "channels.externalSend";
      args: Record<string, unknown>;
      regulatoryMode: boolean;
    }
  ): Promise<{ allowed: boolean; reason?: string }> {
    const verdict = await this.policy.evaluate({
      ...ctx,
      backend: "local",
    });
    if (verdict.action === "block") {
      return {
        allowed: false,
        reason: verdict.blockedBy?.reason ?? "Blocked by policy",
      };
    }
    if (verdict.action === "require_approval") {
      if (!this.approval || !verdict.approval) {
        return {
          allowed: false,
          reason: verdict.approval?.summary ?? "Operator approval required",
        };
      }
      const ok = await this.approval({
        toolName: ctx.toolName,
        args: ctx.args,
        summary: verdict.approval.summary,
        riskLevel: verdict.approval.riskLevel,
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        backend: "local",
      });
      return ok
        ? { allowed: true }
        : { allowed: false, reason: "Approval denied by operator" };
    }
    return { allowed: true };
  }

  async createJob(params: {
    agentId: string;
    sessionId: string;
    name: string;
    cronExpr: string;
    timezone?: string;
    prompt: string;
    regulatoryMode: boolean;
    /** Policy Mode for the creation gate; defaults to the job's mode. */
    gateRegulatoryMode?: boolean;
    targetChannel: string;
    targetRecipient?: string;
    deliverTo?: ScheduledDeliveryTarget;
    missedRunPolicy?: MissedRunPolicy;
    maxCatchUpRuns?: number;
    /** Runtime already evaluated cron_create and any operator approval. */
    skipPolicy?: boolean;
  }): Promise<{
    created: boolean;
    job?: CronJobRecord;
    blockedReason?: string;
  }> {
    if (
      params.missedRunPolicy !== undefined &&
      !isMissedRunPolicy(params.missedRunPolicy)
    ) {
      return { created: false, blockedReason: "Invalid missedRunPolicy." };
    }
    let maxCatchUpRuns = DEFAULT_MAX_CATCH_UP_RUNS;
    try {
      maxCatchUpRuns = clampCatchUpRuns(params.maxCatchUpRuns);
    } catch (err: unknown) {
      return {
        created: false,
        blockedReason: err instanceof Error ? err.message : "Invalid maxCatchUpRuns.",
      };
    }
    const deliverTo = params.deliverTo;
    if (deliverTo && (!deliverTo.channelId.trim() || !deliverTo.recipient.trim())) {
      return {
        created: false,
        blockedReason: "deliverTo requires channelId and recipient.",
      };
    }
    const targetChannel = deliverTo?.channelId.trim() || params.targetChannel;
    const targetRecipient = deliverTo?.recipient.trim() || params.targetRecipient;

    if (!params.skipPolicy) {
      const gate = await this.gate({
        agentId: params.agentId,
        sessionId: params.sessionId,
        toolName: "cron.create",
        requiredCapability: "scheduler.cronWrite",
        args: {
          name: params.name,
          cronExpr: params.cronExpr,
          timezone: params.timezone ?? "UTC",
          prompt: params.prompt,
          regulatoryMode: params.regulatoryMode,
          targetChannel,
          targetRecipient: targetRecipient ?? null,
          ...(params.missedRunPolicy ? { missedRunPolicy: params.missedRunPolicy } : {}),
          ...(params.maxCatchUpRuns !== undefined ? { maxCatchUpRuns } : {}),
        },
        regulatoryMode: params.gateRegulatoryMode ?? params.regulatoryMode,
      });
      if (!gate.allowed) {
        return {
          created: false,
          blockedReason: gate.reason ?? "Blocked by policy",
        };
      }
    }

    const timezone = params.timezone ?? "UTC";
    try {
      const probe = new Cron(params.cronExpr, { timezone });
      probe.stop();
    } catch (err: unknown) {
      return {
        created: false,
        blockedReason:
          err instanceof Error ? err.message : "Invalid cron expression",
      };
    }

    const missedRunPolicy = params.missedRunPolicy ?? "skip";
    const scheduledAt = this.now().toISOString();
    const externalTarget =
      Boolean(targetRecipient) && !DIRECT_CHANNELS.has(targetChannel);
    const job: CronJobRecord = {
      id: `cron_${crypto.randomBytes(5).toString("hex")}`,
      name: params.name,
      cronExpr: params.cronExpr,
      timezone,
      prompt: params.prompt,
      regulatoryMode: params.regulatoryMode,
      targetChannel,
      targetRecipient,
      deliverTo: externalTarget
        ? { channelId: targetChannel, recipient: targetRecipient! }
        : undefined,
      missedRunPolicy,
      maxCatchUpRuns,
      enabled: true,
      lastScheduledAt: scheduledAt,
    };

    this.db
      .prepare(
        `INSERT INTO cron_jobs
          (id, name, cron_expr, timezone, prompt, regulatory_mode, target_channel, target_recipient, enabled,
           missed_run_policy, max_catch_up_runs, last_scheduled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        job.id,
        job.name,
        job.cronExpr,
        job.timezone,
        job.prompt,
        job.regulatoryMode ? 1 : 0,
        job.targetChannel,
        job.targetRecipient ?? null,
        missedRunPolicy,
        maxCatchUpRuns,
        scheduledAt
      );

    if (job.enabled) this.armTimer(job);
    return { created: true, job: this.getJob(job.id) ?? job };
  }

  async deleteJob(
    id: string,
    ctx?: SchedulerGateContext
  ): Promise<{ deleted: boolean; blockedReason?: string }> {
    const job = this.getJob(id);
    if (!job) return { deleted: false, blockedReason: "Unknown job" };
    if (!ctx?.skipPolicy) {
      const gate = await this.gate({
        agentId: ctx?.agentId ?? "operator",
        sessionId: ctx?.sessionId ?? "gateway",
        toolName: "cron.delete",
        requiredCapability: "scheduler.cronWrite",
        args: { id: job.id, name: job.name, cronExpr: job.cronExpr },
        regulatoryMode: ctx?.regulatoryMode ?? false,
      });
      if (!gate.allowed) {
        return { deleted: false, blockedReason: gate.reason ?? "Blocked by policy" };
      }
    }
    this.timers.get(id)?.stop();
    this.timers.delete(id);
    const info = this.db.prepare("DELETE FROM cron_jobs WHERE id = ?").run(id);
    return { deleted: info.changes > 0 };
  }

  async setEnabled(
    id: string,
    enabled: boolean,
    ctx?: SchedulerGateContext
  ): Promise<{ updated: boolean; blockedReason?: string }> {
    const job = this.getJob(id);
    if (!job) return { updated: false, blockedReason: "Unknown job" };
    if (!ctx?.skipPolicy) {
      const gate = await this.gate({
        agentId: ctx?.agentId ?? "operator",
        sessionId: ctx?.sessionId ?? "gateway",
        toolName: "cron.setEnabled",
        requiredCapability: "scheduler.cronWrite",
        args: { id: job.id, name: job.name, enabled },
        regulatoryMode: ctx?.regulatoryMode ?? false,
      });
      if (!gate.allowed) {
        return { updated: false, blockedReason: gate.reason ?? "Blocked by policy" };
      }
    }
    this.db
      .prepare("UPDATE cron_jobs SET enabled = ? WHERE id = ?")
      .run(enabled ? 1 : 0, id);
    const timer = this.timers.get(id);
    if (enabled) {
      this.armTimer({ ...job, enabled: true });
    } else {
      timer?.stop();
      this.timers.delete(id);
    }
    return { updated: true };
  }

  startAll(): void {
    this.stopped = false;
    if (this.bootstrapped) {
      for (const job of this.listJobs()) {
        if (job.enabled) this.armTimer(job);
      }
      return;
    }
    this.bootstrapped = true;
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    try {
      await this.reconcileMissed();
    } catch {
      // A failed catch-up must not prevent future timers from arming.
    }
    if (this.stopped || this.closed) return;
    for (const job of this.listJobs()) {
      if (job.enabled) this.armTimer(job);
    }
  }

  stopAll(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) timer.stop();
    this.timers.clear();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopAll();
    this.db.close();
  }

  private armTimer(job: CronJobRecord): void {
    this.timers.get(job.id)?.stop();
    const timer = new Cron(job.cronExpr, { timezone: job.timezone }, () => {
      const scheduledFor = readCurrentRun(timer) ?? this.now();
      void this.onTick(job.id, scheduledFor);
    });
    this.timers.set(job.id, timer);
  }

  private async onTick(jobId: string, scheduledFor: Date): Promise<void> {
    await this.withJob(jobId, async () => {
      const job = this.getJob(jobId);
      if (!job || !job.enabled) return;
      if (this.lockdownActive()) {
        this.recordLockdown(job, [scheduledFor]);
        return;
      }
      await this.accountMissed(job, scheduledFor);
      const fresh = this.getJob(jobId);
      if (!fresh || !fresh.enabled) return;
      if (
        fresh.lastScheduledAt &&
        Date.parse(fresh.lastScheduledAt) >= scheduledFor.getTime()
      ) {
        return;
      }
      await this.executeSlot(fresh, scheduledFor.toISOString(), 0, true);
    });
  }

  /**
   * Executes a job immediately and routes its output through channel delivery.
   * The manual trigger is itself a scheduler.cronWrite operation.
   */
  async triggerJob(id: string, ctx?: SchedulerGateContext): Promise<TriggerResult> {
    const job = this.getJob(id);
    if (!job) return { executed: false, delivered: false, blockedReason: "Unknown job" };
    const gate = await this.gate({
      agentId: ctx?.agentId ?? "operator",
      sessionId: ctx?.sessionId ?? "gateway",
      toolName: "cron.trigger",
      requiredCapability: "scheduler.cronWrite",
      args: {
        id: job.id,
        name: job.name,
        cronExpr: job.cronExpr,
        targetChannel: job.targetChannel,
      },
      regulatoryMode: ctx?.regulatoryMode ?? false,
    });
    if (!gate.allowed) {
      return {
        executed: false,
        delivered: false,
        blockedReason: gate.reason ?? "Blocked by policy",
      };
    }
    let result: TriggerResult = {
      executed: false,
      delivered: false,
      blockedReason: "Unknown job",
    };
    await this.withJob(id, async () => {
      const current = this.getJob(id);
      if (!current) return;
      if (this.lockdownActive()) {
        const run = this.recordLockdown(current, [this.now()]);
        result = {
          executed: false,
          delivered: false,
          blockedReason: SCHEDULER_LOCKDOWN_BLOCKED,
          runId: run.runId,
          status: "blocked_lockdown",
        };
        return;
      }
      result = await this.executeSlot(current, this.now().toISOString(), 0, false);
    });
    return result;
  }

  private lockdownActive(): boolean {
    return this.isLockdownActive?.() === true;
  }

  private async withJob(id: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.tails.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.then(
      () => undefined,
      () => undefined
    );
    this.tails.set(id, settled);
    await run;
  }

  private async accountMissed(
    job: CronJobRecord,
    untilExclusive: Date
  ): Promise<{
    missedCount: number;
    executed: number;
    skipped: number;
    blockedLockdown: boolean;
  }> {
    if (!job.lastScheduledAt) {
      this.setLastScheduled(job.id, this.now().toISOString());
      return { missedCount: 0, executed: 0, skipped: 0, blockedLockdown: false };
    }
    const { slots, truncated } = enumerateMissedSlots(
      job.cronExpr,
      job.timezone,
      new Date(job.lastScheduledAt),
      untilExclusive
    );
    if (slots.length === 0) {
      return { missedCount: 0, executed: 0, skipped: 0, blockedLockdown: false };
    }
    if (this.lockdownActive()) {
      this.recordLockdown(job, slots);
      return {
        missedCount: slots.length,
        executed: 0,
        skipped: 0,
        blockedLockdown: true,
      };
    }
    const plan = planMissedRuns(
      slots,
      job.missedRunPolicy,
      job.maxCatchUpRuns,
      truncated
    );
    let skipped = 0;
    for (const slot of plan.skip) {
      this.recordSkipped(job, slot.toISOString(), plan.truncated);
      skipped += 1;
    }
    let executed = 0;
    if (plan.coalesced && plan.execute[0]) {
      const fresh = this.getJob(job.id) ?? job;
      await this.executeSlot(fresh, plan.execute[0].toISOString(), plan.missedCount, true);
      executed = 1;
    } else {
      for (const slot of plan.execute) {
        const fresh = this.getJob(job.id) ?? job;
        await this.executeSlot(fresh, slot.toISOString(), 1, true);
        executed += 1;
      }
    }
    return {
      missedCount: plan.missedCount,
      executed,
      skipped,
      blockedLockdown: false,
    };
  }

  private recordLockdown(job: CronJobRecord, slots: Date[]): SchedulerRunRecord {
    const latest = (slots.length > 0 ? slots[slots.length - 1]! : this.now()).toISOString();
    const marker = `${latest}:${slots.length}`;
    const existing = this.lockdownLogged.get(job.id);
    if (existing === marker) {
      const prior = this.listRuns({ jobId: job.id, status: "blocked_lockdown", limit: 1 })[0];
      if (prior) return prior;
    }
    this.lockdownLogged.set(job.id, marker);
    const run = this.insertRun({
      job,
      scheduledFor: latest,
      status: "blocked_lockdown",
      missedCount: Math.max(slots.length, 1),
      citationCount: 0,
      error: SCHEDULER_LOCKDOWN_BLOCKED,
    });
    this.bindRun(job, run, SCHEDULER_LOCKDOWN_BLOCKED, "block", {
      jobId: job.id,
      runId: run.runId,
      missedCount: run.missedCount,
      scheduledFor: latest,
    });
    return this.readRun(run.runId) ?? run;
  }

  private recordSkipped(
    job: CronJobRecord,
    scheduledFor: string,
    truncated: boolean
  ): SchedulerRunRecord {
    const run = this.insertRun({
      job,
      scheduledFor,
      status: "skipped_missed",
      missedCount: 1,
      citationCount: 0,
      error: truncated ? "MISSED_SCAN_TRUNCATED" : undefined,
    });
    this.appendAudit(job, SCHEDULER_MISSED_RUN, "allow", {
      jobId: job.id,
      runId: run.runId,
      scheduledFor,
      policy: job.missedRunPolicy,
      missedCount: 1,
      action: "skip",
    });
    this.bindRun(job, run, SCHEDULER_RUN_COMPLETE, "allow", {
      jobId: job.id,
      runId: run.runId,
      status: "skipped_missed",
      scheduledFor,
      missedCount: 1,
    });
    this.setLastScheduled(job.id, scheduledFor);
    this.touchJobStatus(job.id, "skipped_missed", false);
    return run;
  }

  private async executeSlot(
    job: CronJobRecord,
    scheduledFor: string,
    missedCount: number,
    advanceSchedule: boolean
  ): Promise<TriggerResult> {
    if (this.lockdownActive()) {
      const blocked = this.recordLockdown(job, [new Date(scheduledFor)]);
      return {
        executed: false,
        delivered: false,
        blockedReason: SCHEDULER_LOCKDOWN_BLOCKED,
        runId: blocked.runId,
        status: "blocked_lockdown",
      };
    }

    const startedAt = this.now().toISOString();
    let output = "";
    let execError: string | undefined;
    try {
      output = await this.executeJob(job);
    } catch (err: unknown) {
      execError = err instanceof Error ? err.message : "unknown error";
    }

    if (execError) {
      const failed = this.finishRun({
        job,
        scheduledFor,
        startedAt,
        status: "failed",
        missedCount,
        citationCount: 0,
        error: execError,
        output,
        advanceSchedule,
      });
      if (missedCount > 0) {
        this.appendAudit(job, SCHEDULER_MISSED_RUN, "block", {
          jobId: job.id,
          runId: failed.runId,
          scheduledFor,
          missedCount,
          policy: job.missedRunPolicy,
        });
      }
      return {
        executed: true,
        delivered: false,
        blockedReason: execError,
        runId: failed.runId,
        status: "failed",
      };
    }

    let deliverText = output;
    let citationCount = 0;
    if (job.regulatoryMode || this.regulatoryFloor?.() === true) {
      const sources = this.getValidatedSources?.() ?? [];
      const check = verifyScheduledCitations(
        output,
        sources,
        this.failClosedOnNoSources
      );
      citationCount = check.citationCount;
      if (!check.passed || !check.verifiedOutput) {
        const outputSha256 = sha256Hex(output);
        const failed = this.finishRun({
          job,
          scheduledFor,
          startedAt,
          status: "failed",
          missedCount,
          citationCount,
          error: REGULATORY_CITATION_FAILED,
          outputSha256,
          auditCode: REGULATORY_CITATION_FAILED,
          auditOutcome: "block",
          advanceSchedule,
        });
        return {
          executed: true,
          delivered: false,
          blockedReason: REGULATORY_CITATION_FAILED,
          runId: failed.runId,
          status: "failed",
        };
      }
      deliverText = check.verifiedOutput;
    }

    const outputSha256 = sha256Hex(deliverText);
    const external = !DIRECT_CHANNELS.has(job.targetChannel);
    if (external) {
      const gate = await this.gate({
        agentId: `scheduler:${job.id}`,
        sessionId: `cron_${job.id}`,
        toolName: "channel_send",
        requiredCapability: "channels.externalSend",
        args: {
          channel: job.targetChannel,
          recipient: job.targetRecipient ?? null,
        },
        regulatoryMode: job.regulatoryMode,
      });
      if (!gate.allowed) {
        const blocked = this.finishRun({
          job,
          scheduledFor,
          startedAt,
          status: "blocked_policy",
          missedCount,
          citationCount,
          error: gate.reason ?? "Channel delivery blocked by policy",
          outputSha256,
          auditOutcome: "block",
          advanceSchedule,
        });
        return {
          executed: true,
          delivered: false,
          output: deliverText,
          blockedReason: gate.reason ?? "Channel delivery blocked by policy",
          runId: blocked.runId,
          status: "blocked_policy",
        };
      }
    }

    let delivery: ScheduledDeliveryInfo | undefined;
    try {
      const info = await this.deliverToChannel(
        job.targetChannel,
        deliverText,
        job.targetRecipient
      );
      if (info && typeof info === "object") delivery = info;
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : "Channel delivery failed";
      const failed = this.finishRun({
        job,
        scheduledFor,
        startedAt,
        status: "failed",
        missedCount,
        citationCount,
        error: reason,
        outputSha256,
        auditOutcome: "block",
        advanceSchedule,
      });
      return {
        executed: true,
        delivered: false,
        blockedReason: reason,
        runId: failed.runId,
        status: "failed",
      };
    }

    let receiptId: string | undefined;
    if (external) {
      receiptId = this.recordReceipt({
        job,
        outputSha256,
        host: delivery?.host ?? job.targetChannel,
        httpStatus: delivery?.httpStatus,
        channelReceiptId: delivery?.receiptId,
      });
    }

    const succeeded = this.finishRun({
      job,
      scheduledFor,
      startedAt,
      status: "succeeded",
      missedCount,
      citationCount,
      outputSha256,
      receiptId,
      deliverText,
      advanceSchedule,
    });
    return {
      executed: true,
      delivered: true,
      output: deliverText,
      runId: succeeded.runId,
      status: "succeeded",
      receiptId,
    };
  }

  private finishRun(input: {
    job: CronJobRecord;
    scheduledFor: string;
    startedAt: string;
    status: SchedulerRunStatus;
    missedCount: number;
    citationCount: number;
    error?: string;
    output?: string;
    outputSha256?: string;
    receiptId?: string;
    deliverText?: string;
    auditCode?: string;
    auditOutcome?: "allow" | "block";
    advanceSchedule?: boolean;
  }): SchedulerRunRecord {
    const outputSha256 =
      input.outputSha256 ??
      (input.deliverText !== undefined
        ? sha256Hex(input.deliverText)
        : input.output !== undefined
          ? sha256Hex(input.output)
          : undefined);
    const run = this.insertRun({
      job: input.job,
      scheduledFor: input.scheduledFor,
      startedAt: input.startedAt,
      status: input.status,
      missedCount: input.missedCount,
      citationCount: input.citationCount,
      outputSha256,
      error: input.error,
      deliveryReceiptId: input.receiptId,
    });
    if (input.missedCount > 0 && input.status !== "skipped_missed") {
      this.appendAudit(input.job, SCHEDULER_MISSED_RUN, input.auditOutcome ?? "allow", {
        jobId: input.job.id,
        runId: run.runId,
        scheduledFor: input.scheduledFor,
        missedCount: input.missedCount,
        policy: input.job.missedRunPolicy,
        status: input.status,
      });
    }
    if (input.auditCode && input.auditCode !== SCHEDULER_RUN_COMPLETE) {
      this.appendAudit(
        input.job,
        input.auditCode,
        input.auditOutcome ?? "block",
        {
          jobId: input.job.id,
          runId: run.runId,
          status: input.status,
          citationCount: input.citationCount,
          error: input.error,
        },
        outputSha256
      );
    }
    this.bindRun(
      input.job,
      run,
      SCHEDULER_RUN_COMPLETE,
      input.auditOutcome ?? (input.status === "succeeded" ? "allow" : "block"),
      {
        jobId: input.job.id,
        runId: run.runId,
        status: input.status,
        scheduledFor: input.scheduledFor,
        missedCount: input.missedCount,
        citationCount: input.citationCount,
        regulatoryMode: input.job.regulatoryMode,
        channelId: input.job.targetChannel,
        recipient: input.job.targetRecipient ?? null,
        deliveryReceiptId: input.receiptId ?? null,
        outputSha256: outputSha256 ?? null,
        error: input.error ?? null,
      },
      outputSha256
    );
    if (input.advanceSchedule !== false) {
      this.setLastScheduled(input.job.id, input.scheduledFor);
    }
    this.touchJobStatus(input.job.id, jobLastStatus(input.status), true);
    return this.readRun(run.runId) ?? run;
  }

  private recordReceipt(input: {
    job: CronJobRecord;
    outputSha256: string;
    host: string;
    httpStatus?: number;
    channelReceiptId?: string;
  }): string {
    const receiptId = `rcpt_${crypto.randomBytes(8).toString("hex")}`;
    const deliveredAt = this.now().toISOString();
    const runIdPlaceholder = "";
    this.db
      .prepare(
        `INSERT INTO scheduler_receipts
          (receipt_id, run_id, job_id, channel_id, recipient, host, output_sha256, delivered_at, http_status, channel_receipt_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        receiptId,
        runIdPlaceholder,
        input.job.id,
        input.job.targetChannel,
        input.job.targetRecipient ?? "",
        input.host,
        input.outputSha256,
        deliveredAt,
        input.httpStatus ?? null,
        input.channelReceiptId ?? null
      );
    const hash = this.appendAudit(
      input.job,
      SCHEDULER_DELIVERY_RECEIPT,
      "allow",
      {
        receiptId,
        jobId: input.job.id,
        channelId: input.job.targetChannel,
        recipient: input.job.targetRecipient ?? null,
        host: input.host,
        outputSha256: input.outputSha256,
        channelReceiptId: input.channelReceiptId ?? null,
      },
      input.outputSha256
    );
    if (hash) {
      this.db
        .prepare(
          "UPDATE scheduler_receipts SET audit_entry_hash = ? WHERE receipt_id = ?"
        )
        .run(hash, receiptId);
    }
    return receiptId;
  }

  private insertRun(input: {
    job: CronJobRecord;
    scheduledFor: string;
    startedAt?: string;
    status: SchedulerRunStatus;
    missedCount: number;
    citationCount: number;
    outputSha256?: string;
    error?: string;
    deliveryReceiptId?: string;
  }): SchedulerRunRecord {
    const runId = `run_${crypto.randomBytes(8).toString("hex")}`;
    const startedAt = input.startedAt ?? this.now().toISOString();
    const finishedAt = this.now().toISOString();
    this.db
      .prepare(
        `INSERT INTO scheduler_runs
          (run_id, job_id, scheduled_for, started_at, finished_at, status, missed_count,
           regulatory_mode, citation_count, output_sha256, channel_id, recipient,
           delivery_receipt_id, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        runId,
        input.job.id,
        input.scheduledFor,
        startedAt,
        finishedAt,
        input.status,
        input.missedCount,
        input.job.regulatoryMode ? 1 : 0,
        input.citationCount,
        input.outputSha256 ?? null,
        input.job.targetChannel,
        input.job.targetRecipient ?? null,
        input.deliveryReceiptId ?? null,
        input.error ?? null
      );
    if (input.deliveryReceiptId) {
      this.db
        .prepare("UPDATE scheduler_receipts SET run_id = ? WHERE receipt_id = ?")
        .run(runId, input.deliveryReceiptId);
    }
    return {
      runId,
      jobId: input.job.id,
      scheduledFor: input.scheduledFor,
      startedAt,
      finishedAt,
      status: input.status,
      missedCount: input.missedCount,
      regulatoryMode: input.job.regulatoryMode,
      citationCount: input.citationCount,
      outputSha256: input.outputSha256,
      channelId: input.job.targetChannel,
      recipient: input.job.targetRecipient,
      deliveryReceiptId: input.deliveryReceiptId,
      error: input.error,
    };
  }

  private readRun(runId: string): SchedulerRunRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM scheduler_runs WHERE run_id = ?")
      .get(runId) as RunRow | undefined;
    return row ? rowToRun(row) : undefined;
  }

  private bindRun(
    job: CronJobRecord,
    run: SchedulerRunRecord,
    code: string,
    outcome: "allow" | "block",
    reason: Record<string, unknown>,
    evidenceSha256?: string
  ): void {
    const hash = this.appendAudit(job, code, outcome, reason, evidenceSha256);
    if (!hash) return;
    this.db
      .prepare("UPDATE scheduler_runs SET audit_entry_hash = ? WHERE run_id = ?")
      .run(hash, run.runId);
  }

  private appendAudit(
    job: CronJobRecord,
    code: string,
    outcome: "allow" | "block",
    reason: Record<string, unknown>,
    evidenceSha256?: string
  ): string | undefined {
    if (!this.audit) return undefined;
    const entry = this.audit.append({
      sessionId: `cron_${job.id}`,
      agentId: "cron",
      toolName: code === SCHEDULER_DELIVERY_RECEIPT ? "scheduler.deliver" : "scheduler.run",
      hookId: "scheduler",
      outcome,
      code,
      reason: JSON.stringify(reason),
      evidenceSha256,
    });
    return entry.entryHash;
  }

  private setLastScheduled(jobId: string, scheduledFor: string): void {
    const current = this.getJob(jobId);
    if (
      current?.lastScheduledAt &&
      Date.parse(current.lastScheduledAt) >= Date.parse(scheduledFor)
    ) {
      return;
    }
    this.db
      .prepare("UPDATE cron_jobs SET last_scheduled_at = ? WHERE id = ?")
      .run(scheduledFor, jobId);
  }

  private touchJobStatus(jobId: string, status: string, ran: boolean): void {
    if (ran) {
      this.db
        .prepare(
          "UPDATE cron_jobs SET last_run_at = ?, last_status = ? WHERE id = ?"
        )
        .run(this.now().toISOString(), status, jobId);
      return;
    }
    this.db
      .prepare("UPDATE cron_jobs SET last_status = ? WHERE id = ?")
      .run(status, jobId);
  }
}

function readCurrentRun(timer: Cron): Date | null {
  const candidate = timer as Cron & { currentRun?: () => Date | null };
  if (typeof candidate.currentRun !== "function") return null;
  const value = candidate.currentRun();
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

export function normalizeCron(
  job: CronJobRecord
): import("./automationTriggers.js").BotAutomation {
  return {
    id: job.id,
    botId: "cron",
    name: job.name,
    enabled: job.enabled,
    revision: 1,
    nextRunAt: job.nextRunAt,
    trigger: { kind: "cron", expression: job.cronExpr, timezone: job.timezone },
    action: { kind: "prompt", prompt: job.prompt },
  };
}
