import crypto from "node:crypto";
import path from "node:path";
import Database from "better-sqlite3";
import { Cron } from "croner";
import type { PolicyEngine } from "@vanta-prime/policy";

export interface CronJobRecord {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  prompt: string;
  regulatoryMode: boolean;
  targetChannel: string;
  targetRecipient?: string;
  enabled: boolean;
  lastRunAt?: string;
  lastStatus?: string;
}

export type JobExecutor = (job: CronJobRecord) => Promise<string>;
export type ChannelDeliverer = (
  channel: string,
  message: string,
  recipient?: string
) => Promise<void>;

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

export interface SchedulerOptions {
  dbPath?: string;
  approval?: SchedulerApprovalResolver;
}

export interface TriggerResult {
  executed: boolean;
  delivered: boolean;
  output?: string;
  blockedReason?: string;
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
}

function rowToJob(r: CronRow): CronJobRecord {
  return {
    id: r.id,
    name: r.name,
    cronExpr: r.cron_expr,
    timezone: r.timezone,
    prompt: r.prompt,
    regulatoryMode: r.regulatory_mode === 1,
    targetChannel: r.target_channel,
    targetRecipient: r.target_recipient ?? undefined,
    enabled: r.enabled === 1,
    lastRunAt: r.last_run_at ?? undefined,
    lastStatus: r.last_status ?? undefined,
  };
}

/**
 * Persistent cron scheduler. Jobs live in SQLite (cron_jobs), execute inside
 * the Gateway daemon, and route output to a registered channel. Create, edit
 * (enable/disable), delete, and manual trigger are gated by scheduler.cronWrite;
 * delivery to external channels is gated by channels.externalSend.
 */
export class CronScheduler {
  private readonly db: Database.Database;
  private timers = new Map<string, Cron>();
  private readonly approval?: SchedulerApprovalResolver;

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
    this.initSchema();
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
        last_status TEXT
      );
    `);
  }

  listJobs(): CronJobRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM cron_jobs ORDER BY id ASC")
      .all() as CronRow[];
    return rows.map(rowToJob);
  }

  getJob(id: string): CronJobRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM cron_jobs WHERE id = ?")
      .get(id) as CronRow | undefined;
    return row ? rowToJob(row) : undefined;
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
    /** Runtime already evaluated cron_create and any operator approval. */
    skipPolicy?: boolean;
  }): Promise<{
    created: boolean;
    job?: CronJobRecord;
    blockedReason?: string;
  }> {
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
          targetChannel: params.targetChannel,
          targetRecipient: params.targetRecipient ?? null,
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

    const job: CronJobRecord = {
      id: `cron_${crypto.randomBytes(5).toString("hex")}`,
      name: params.name,
      cronExpr: params.cronExpr,
      timezone,
      prompt: params.prompt,
      regulatoryMode: params.regulatoryMode,
      targetChannel: params.targetChannel,
      targetRecipient: params.targetRecipient,
      enabled: true,
    };

    this.db
      .prepare(
        `INSERT INTO cron_jobs
          (id, name, cron_expr, timezone, prompt, regulatory_mode, target_channel, target_recipient, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
      )
      .run(
        job.id,
        job.name,
        job.cronExpr,
        job.timezone,
        job.prompt,
        job.regulatoryMode ? 1 : 0,
        job.targetChannel,
        job.targetRecipient ?? null
      );

    if (job.enabled) this.armTimer(job);
    return { created: true, job };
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
    for (const job of this.listJobs()) {
      if (job.enabled) this.armTimer(job);
    }
  }

  stopAll(): void {
    for (const timer of this.timers.values()) timer.stop();
    this.timers.clear();
  }

  close(): void {
    this.stopAll();
    this.db.close();
  }

  private armTimer(job: CronJobRecord): void {
    this.timers.get(job.id)?.stop();
    const timer = new Cron(
      job.cronExpr,
      { timezone: job.timezone },
      () => {
        void this.executeAndDeliver(job.id);
      }
    );
    this.timers.set(job.id, timer);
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
    return this.executeAndDeliver(id);
  }

  private async executeAndDeliver(id: string): Promise<TriggerResult> {
    const job = this.getJob(id);
    if (!job) {
      return { executed: false, delivered: false, blockedReason: "Unknown job" };
    }

    let output: string;
    let status = "ok";
    try {
      output = await this.executeJob(job);
    } catch (err: unknown) {
      output = `Job failed: ${err instanceof Error ? err.message : "unknown error"}`;
      status = "error";
    }

    let delivered = false;
    let blockedReason: string | undefined;

    if (!DIRECT_CHANNELS.has(job.targetChannel)) {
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
        blockedReason = gate.reason ?? "Channel delivery blocked by policy";
      } else {
        await this.deliverToChannel(
          job.targetChannel,
          output,
          job.targetRecipient
        );
        delivered = true;
      }
    } else {
      await this.deliverToChannel(job.targetChannel, output, job.targetRecipient);
      delivered = true;
    }

    this.db
      .prepare(
        "UPDATE cron_jobs SET last_run_at = ?, last_status = ? WHERE id = ?"
      )
      .run(new Date().toISOString(), status, job.id);

    return { executed: true, delivered, output, blockedReason };
  }
}
