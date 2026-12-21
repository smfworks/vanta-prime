import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChannelManager, type ChannelConfig } from "@vanta-prime/channels";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type ValidatedSource,
} from "@vanta-prime/policy";
import { CronScheduler, type SchedulerRunStatus } from "../index.js";

const RETENTION_SOURCE: ValidatedSource = {
  id: "SRC-001",
  title: "Records Retention Standard",
  uri: "file:///corpus/retention.txt",
  approvedBy: "records-office",
  approvedAt: "2026-01-15T00:00:00.000Z",
};

const CITED =
  "Records are kept for seven years under the retention standard [SRC-001].";
const UNCITED = "Records are kept forever.";

let dir: string;
const audits: AuditLog[] = [];
const schedulers: CronScheduler[] = [];
const servers: http.Server[] = [];

function tempDir(): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-scheduler-64-"));
  return dir;
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) {
    try {
      scheduler.close();
    } catch {
      // already closed
    }
  }
  for (const audit of audits.splice(0)) {
    try {
      audit.close();
    } catch {
      // already closed
    }
  }
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) await closeServer(server);
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

function policyFor(
  workspace: string,
  audit: AuditLog,
  caps: Record<string, { enabled: boolean; approval?: "allow" | "ask" }>
): PolicyEngine {
  const settings = applySettingsPatch(
    loadDefaultSettings(workspace),
    { capabilities: caps },
    workspace
  );
  return new PolicyEngine(settings, { audit });
}

function openScheduler(input: {
  workspace: string;
  policy: PolicyEngine;
  audit: AuditLog;
  now: () => Date;
  execute?: (prompt: string) => string;
  deliver?: (channel: string, message: string, recipient?: string) => Promise<void>;
  lockdown?: () => boolean;
  sources?: readonly ValidatedSource[];
}): CronScheduler {
  const scheduler = new CronScheduler(
    input.workspace,
    input.policy,
    async (job) => (input.execute ? input.execute(job.prompt) : CITED),
    async (channel, message, recipient) => {
      if (input.deliver) await input.deliver(channel, message, recipient);
    },
    {
      dbPath: path.join(input.workspace, "scheduler.sqlite"),
      audit: input.audit,
      now: input.now,
      isLockdownActive: input.lockdown,
      getValidatedSources: () => input.sources ?? [RETENTION_SOURCE],
    }
  );
  schedulers.push(scheduler);
  return scheduler;
}

async function listen(): Promise<{
  url: string;
  requests: Array<{ url: string; body: string }>;
}> {
  const requests: Array<{ url: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({
        url: req.url ?? "/",
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(204);
      res.end();
    });
  });
  servers.push(server);
  const url = await new Promise<string>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to bind mock channel."));
        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
    server.on("error", reject);
  });
  return { url, requests };
}

async function createHourly(
  scheduler: CronScheduler,
  policy: MissedPolicy,
  maxCatchUpRuns?: number
): Promise<string> {
  const created = await scheduler.createJob({
    agentId: "primary",
    sessionId: "s1",
    name: policy,
    cronExpr: "0 * * * *",
    timezone: "UTC",
    prompt: "report",
    regulatoryMode: false,
    targetChannel: "web",
    missedRunPolicy: policy,
    maxCatchUpRuns,
  });
  expect(created.created).toBe(true);
  scheduler.stopAll();
  return created.job!.id;
}

type MissedPolicy = "skip" | "run_once" | "catch_up";

function statuses(scheduler: CronScheduler, status: SchedulerRunStatus): number {
  return scheduler.listRuns({ status, limit: 100 }).length;
}

describe("missed-run policies", () => {
  it("records skipped slots across a restart without executing them", async () => {
    const workspace = tempDir();
    const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
    audits.push(audit);
    let now = new Date("2026-06-01T00:00:00.000Z");
    const calls: string[] = [];
    const policy = policyFor(workspace, audit, {
      "scheduler.cronWrite": { enabled: true, approval: "allow" },
    });
    const first = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
      execute: () => {
        calls.push("run");
        return "ok";
      },
    });
    const jobId = await createHourly(first, "skip");
    first.close();

    now = new Date("2026-06-01T05:30:00.000Z");
    const restarted = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
      execute: () => {
        calls.push("run");
        return "ok";
      },
    });
    const inspection = restarted.inspectMissed(jobId);
    expect(inspection[0]?.missedCount).toBe(5);
    expect(inspection[0]?.skip).toHaveLength(5);
    const reconciled = await restarted.reconcileMissed(jobId);
    expect(reconciled.jobs[0]).toMatchObject({
      missedCount: 5,
      executed: 0,
      skipped: 5,
    });
    expect(calls).toEqual([]);
    expect(statuses(restarted, "skipped_missed")).toBe(5);
    expect(audit.listAll().some((entry) => entry.code === "SCHEDULER_MISSED_RUN")).toBe(
      true
    );
    expect(audit.verifyChain().ok).toBe(true);
    expect(restarted.inspectMissed(jobId)[0]?.missedCount).toBe(0);
  });

  it("coalesces every missed slot into one run_once catch-up", async () => {
    const workspace = tempDir();
    const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
    audits.push(audit);
    let now = new Date("2026-06-01T00:00:00.000Z");
    let runs = 0;
    const policy = policyFor(workspace, audit, {
      "scheduler.cronWrite": { enabled: true, approval: "allow" },
    });
    const first = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
      execute: () => {
        runs += 1;
        return "caught up";
      },
    });
    const jobId = await createHourly(first, "run_once");
    first.close();

    now = new Date("2026-06-01T05:30:00.000Z");
    const restarted = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
      execute: () => {
        runs += 1;
        return "caught up";
      },
    });
    const reconciled = await restarted.reconcileMissed(jobId);
    expect(reconciled.jobs[0]).toMatchObject({ missedCount: 5, executed: 1, skipped: 0 });
    expect(runs).toBe(1);
    const history = restarted.listRuns({ jobId });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      status: "succeeded",
      missedCount: 5,
    });
    expect(history[0]?.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("bounds catch_up to maxCatchUpRuns and skips the older slots", async () => {
    const workspace = tempDir();
    const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
    audits.push(audit);
    let now = new Date("2026-06-01T00:00:00.000Z");
    let runs = 0;
    const policy = policyFor(workspace, audit, {
      "scheduler.cronWrite": { enabled: true, approval: "allow" },
    });
    const first = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
    });
    const jobId = await createHourly(first, "catch_up", 3);
    first.close();

    now = new Date("2026-06-01T05:30:00.000Z");
    const restarted = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
      execute: () => {
        runs += 1;
        return "slot";
      },
    });
    const reconciled = await restarted.reconcileMissed(jobId);
    expect(reconciled.jobs[0]).toMatchObject({
      missedCount: 5,
      executed: 3,
      skipped: 2,
    });
    expect(runs).toBe(3);
    expect(statuses(restarted, "succeeded")).toBe(3);
    expect(statuses(restarted, "skipped_missed")).toBe(2);
    const again = await restarted.reconcileMissed(jobId);
    expect(again.jobs[0]?.missedCount).toBe(0);
    expect(runs).toBe(3);
  });
});

describe("durable run history and lockdown", () => {
  it("keeps runs and receipt hashes verifiable after a restart", async () => {
    const workspace = tempDir();
    const auditPath = path.join(workspace, "audit.sqlite");
    const dbPath = path.join(workspace, "scheduler.sqlite");
    let audit = new AuditLog(auditPath);
    audits.push(audit);
    const policy = policyFor(workspace, audit, {
      "scheduler.cronWrite": { enabled: true, approval: "allow" },
      "channels.externalSend": { enabled: true, approval: "allow" },
    });
    const now = new Date("2026-06-02T12:00:00.000Z");
    const first = new CronScheduler(
      workspace,
      policy,
      async () => CITED,
      async () => ({ host: "ops.example", httpStatus: 204, receiptId: "chrcpt_test" }),
      {
        dbPath,
        audit,
        now: () => now,
        getValidatedSources: () => [RETENTION_SOURCE],
      }
    );
    const created = await first.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "external",
      cronExpr: "0 2 * * *",
      prompt: "report",
      regulatoryMode: true,
      targetChannel: "ops-webhook",
      deliverTo: { channelId: "ops-webhook", recipient: "ops-room" },
    });
    expect(created.created).toBe(true);
    const triggered = await first.triggerJob(created.job!.id);
    expect(triggered.delivered).toBe(true);
    expect(triggered.receiptId).toBeDefined();
    first.close();
    audit.close();

    audit = new AuditLog(auditPath);
    audits.push(audit);
    const reopened = new CronScheduler(
      workspace,
      policy,
      async () => CITED,
      async () => undefined,
      { dbPath, audit, now: () => now, getValidatedSources: () => [RETENTION_SOURCE] }
    );
    schedulers.push(reopened);
    const runs = reopened.listRuns({ jobId: created.job!.id });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("succeeded");
    const receipt = reopened.getReceipt(triggered.receiptId!);
    expect(receipt).toMatchObject({
      channelId: "ops-webhook",
      recipient: "ops-room",
      host: "ops.example",
      httpStatus: 204,
      channelReceiptId: "chrcpt_test",
      runId: runs[0]?.runId,
    });
    const events = audit.listAll();
    expect(events.some((entry) => entry.entryHash === runs[0]?.auditEntryHash)).toBe(true);
    expect(events.some((entry) => entry.code === "SCHEDULER_DELIVERY_RECEIPT")).toBe(true);
    expect(events.some((entry) => entry.code === "SCHEDULER_RUN_COMPLETE")).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("blocks scheduled execution during Integrity Lockdown and logs the block", async () => {
    const workspace = tempDir();
    const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
    audits.push(audit);
    let locked = true;
    let runs = 0;
    const now = new Date("2026-06-03T00:00:00.000Z");
    const policy = policyFor(workspace, audit, {
      "scheduler.cronWrite": { enabled: true, approval: "allow" },
    });
    const scheduler = openScheduler({
      workspace,
      policy,
      audit,
      now: () => now,
      lockdown: () => locked,
      execute: () => {
        runs += 1;
        return "should not run";
      },
    });
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "locked",
      cronExpr: "0 * * * *",
      prompt: "report",
      regulatoryMode: false,
      targetChannel: "web",
      missedRunPolicy: "run_once",
    });
    const blocked = await scheduler.triggerJob(created.job!.id);
    expect(blocked.executed).toBe(false);
    expect(blocked.status).toBe("blocked_lockdown");
    expect(runs).toBe(0);
    expect(audit.listAll().some((entry) => entry.code === "SCHEDULER_LOCKDOWN_BLOCKED")).toBe(
      true
    );

    locked = false;
    const released = await scheduler.triggerJob(created.job!.id);
    expect(released.executed).toBe(true);
    expect(released.delivered).toBe(true);
    expect(runs).toBe(1);
    expect(audit.verifyChain().ok).toBe(true);
  });
});

describe("Regulatory Mode scheduled channel delivery", () => {
  it("delivers a cited report through channels and blocks an unverified report first", async () => {
    const workspace = tempDir();
    const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
    audits.push(audit);
    const mock = await listen();
    const channel: ChannelConfig = {
      id: "ops-webhook",
      adapter: "webhook",
      enabled: true,
      recipientAllowlist: ["ops-room"],
      allowedCapabilities: [],
      outboundUrl: `${mock.url}/hooks/report`,
      declaredHosts: ["127.0.0.1"],
      secretRef: "none",
      inboundSecretRef: "none",
    };
    const policy = policyFor(workspace, audit, {
      "scheduler.cronWrite": { enabled: true, approval: "allow" },
      "channels.externalSend": { enabled: true, approval: "allow" },
    });
    const channels = new ChannelManager({
      workspaceRoot: workspace,
      settings: () => policy.getSettings(),
      policy,
      audit,
      channels: [channel],
    });
    const outputs = [CITED, UNCITED];
    const scheduler = new CronScheduler(
      workspace,
      policy,
      async () => outputs.shift() ?? UNCITED,
      async (channelId, message, recipient) => {
        const receipt = await channels.send({
          channelId,
          recipient: recipient ?? "",
          text: message,
          sessionId: "cron",
          agentId: "scheduler",
        });
        return {
          receiptId: receipt.id,
          host: channels.get(channelId)?.outboundHost,
          httpStatus: receipt.httpStatus,
          messageSha256: receipt.messageSha256,
        };
      },
      {
        dbPath: path.join(workspace, "scheduler.sqlite"),
        audit,
        getValidatedSources: () => [RETENTION_SOURCE],
      }
    );
    schedulers.push(scheduler);

    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "regulatory-report",
      cronExpr: "0 2 * * *",
      prompt: "How long are records kept?",
      regulatoryMode: true,
      targetChannel: "web",
      deliverTo: { channelId: "ops-webhook", recipient: "ops-room" },
    });
    expect(created.job?.regulatoryMode).toBe(true);
    expect(created.job?.deliverTo).toEqual({
      channelId: "ops-webhook",
      recipient: "ops-room",
    });

    const delivered = await scheduler.triggerJob(created.job!.id);
    expect(delivered.delivered).toBe(true);
    expect(delivered.output).toContain("[SRC-001]");
    expect(delivered.output).toContain("### Validated Sources");
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]?.url).toBe("/hooks/report");
    const payload = JSON.parse(mock.requests[0]!.body) as {
      recipient: string;
      text: string;
    };
    expect(payload.recipient).toBe("ops-room");
    expect(payload.text).toContain("[SRC-001]");
    expect(payload.text).not.toContain("REGULATORY_CITATION_FAILED");

    const receipts = scheduler.listReceipts({ jobId: created.job!.id });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      channelId: "ops-webhook",
      recipient: "ops-room",
      host: "127.0.0.1",
    });
    expect(receipts[0]?.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);

    const blocked = await scheduler.triggerJob(created.job!.id);
    expect(blocked.delivered).toBe(false);
    expect(blocked.status).toBe("failed");
    expect(blocked.blockedReason).toBe("REGULATORY_CITATION_FAILED");
    expect(blocked.output).toBeUndefined();
    expect(mock.requests).toHaveLength(1);
    expect(
      audit.listAll().some((entry) => entry.code === "REGULATORY_CITATION_FAILED")
    ).toBe(true);
    expect(audit.listAll().some((entry) => entry.reason?.includes(UNCITED))).toBe(false);
    expect(audit.verifyChain().ok).toBe(true);
  });
});
