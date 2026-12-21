import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import { CronScheduler, type SchedulerOptions } from "../index.js";

let dir: string;

function makeScheduler(
  patch?: Parameters<typeof applySettingsPatch>[1],
  approval?: (req: { toolName: string }) => Promise<boolean>,
  extra?: Omit<SchedulerOptions, "dbPath" | "approval">
) {
  let settings = loadDefaultSettings(dir);
  if (patch) settings = applySettingsPatch(settings, patch, dir);
  const policy = new PolicyEngine(settings);
  const executeJob = vi.fn(async () => "Records are kept for seven years [SRC-001].\n\n---\n\n### Validated Sources & Citations");
  const deliver = vi.fn(async () => undefined);
  const scheduler = new CronScheduler(dir, policy, executeJob, deliver, {
    dbPath: path.join(dir, "vanta.db"),
    approval,
    ...extra,
  });
  return { scheduler, policy, executeJob, deliver };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-scheduler-"));
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("CronScheduler", () => {
  it("blocks job creation while scheduler.cronWrite is OFF", async () => {
    const { scheduler } = makeScheduler();
    const res = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "nightly",
      cronExpr: "0 2 * * *",
      prompt: "Run the report",
      regulatoryMode: true,
      targetChannel: "web",
    });
    expect(res.created).toBe(false);
    expect(res.blockedReason).toContain("scheduler.cronWrite");
    expect(scheduler.listJobs()).toEqual([]);
    scheduler.close();
  });

  it("reports pending approval for ask-mode creation", async () => {
    const { scheduler } = makeScheduler({
      capabilities: { "scheduler.cronWrite": { enabled: true } },
    });
    const res = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "nightly",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(res.created).toBe(false);
    expect(res.blockedReason).toContain("Approve");
    scheduler.close();
  });

  it("persists a job, rejects invalid cron expressions, and deletes jobs", async () => {
    const { scheduler } = makeScheduler({
      capabilities: { "scheduler.cronWrite": { enabled: true, approval: "allow" } },
    });
    const bad = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "bad",
      cronExpr: "not a cron",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(bad.created).toBe(false);

    const ok = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "nightly",
      cronExpr: "0 2 * * *",
      prompt: "Run the report",
      regulatoryMode: true,
      targetChannel: "web",
      targetRecipient: "ops",
    });
    expect(ok.created).toBe(true);
    expect(scheduler.listJobs()).toHaveLength(1);
    expect(scheduler.listJobs()[0]).toMatchObject({
      name: "nightly",
      regulatoryMode: true,
      targetChannel: "web",
      targetRecipient: "ops",
      enabled: true,
    });

    expect((await scheduler.deleteJob(ok.job!.id)).deleted).toBe(true);
    expect(scheduler.listJobs()).toEqual([]);
    scheduler.close();
  });

  it("triggers a Regulatory Mode job and delivers the cited output to the web channel", async () => {
    const { scheduler, executeJob, deliver } = makeScheduler(
      {
        capabilities: { "scheduler.cronWrite": { enabled: true, approval: "allow" } },
      },
      undefined,
      {
        getValidatedSources: () => [
          {
            id: "SRC-001",
            title: "Records Retention Standard",
            uri: "file:///corpus/retention.txt",
            approvedBy: "records-office",
            approvedAt: "2026-01-15T00:00:00.000Z",
          },
        ],
      }
    );
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "cited-report",
      cronExpr: "0 2 * * *",
      prompt: "How long are records kept?",
      regulatoryMode: true,
      targetChannel: "web",
    });
    expect(created.created).toBe(true);

    const result = await scheduler.triggerJob(created.job!.id);
    expect(result.executed).toBe(true);
    expect(result.delivered).toBe(true);
    expect(executeJob).toHaveBeenCalledWith(
      expect.objectContaining({ regulatoryMode: true, prompt: "How long are records kept?" })
    );
    expect(result.output).toContain("### Validated Sources & Citations");
    expect(deliver).toHaveBeenCalledWith(
      "web",
      expect.stringContaining("[SRC-001]"),
      undefined
    );

    const job = scheduler.getJob(created.job!.id)!;
    expect(job.lastRunAt).toBeDefined();
    expect(job.lastStatus).toBe("ok");
    scheduler.close();
  });

  it("blocks external channel delivery while channels.externalSend is OFF", async () => {
    const { scheduler, deliver } = makeScheduler({
      capabilities: { "scheduler.cronWrite": { enabled: true, approval: "allow" } },
    });
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "slack-report",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "slack",
      targetRecipient: "#ops",
    });
    const blocked = await scheduler.triggerJob(created.job!.id);
    expect(blocked.executed).toBe(true);
    expect(blocked.delivered).toBe(false);
    expect(blocked.blockedReason).toContain("channels.externalSend");
    expect(deliver).not.toHaveBeenCalled();
    scheduler.close();
  });

  it("delivers to external channels once channels.externalSend is allowed", async () => {
    const { scheduler, policy, deliver } = makeScheduler({
      capabilities: {
        "scheduler.cronWrite": { enabled: true, approval: "allow" },
        "channels.externalSend": { enabled: true, approval: "allow" },
      },
    });
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "slack-report",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "slack",
      targetRecipient: "#ops",
    });
    expect(created.created).toBe(true);

    const result = await scheduler.triggerJob(created.job!.id);
    expect(result.delivered).toBe(true);
    expect(deliver).toHaveBeenCalledWith("slack", expect.any(String), "#ops");

    // Turning the capability back off blocks the next delivery.
    policy.updateSettings(
      applySettingsPatch(
        policy.getSettings(),
        { capabilities: { "channels.externalSend": { enabled: false } } },
        dir
      )
    );
    const blocked = await scheduler.triggerJob(created.job!.id);
    expect(blocked.delivered).toBe(false);
    scheduler.close();
  });

  it("fires an armed cron timer and delivers its output", async () => {
    const { scheduler, deliver } = makeScheduler({
      capabilities: { "scheduler.cronWrite": { enabled: true, approval: "allow" } },
    });
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "every-second",
      cronExpr: "* * * * * *",
      timezone: "UTC",
      prompt: "tick",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(created.created).toBe(true);

    const deadline = Date.now() + 3000;
    while (deliver.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(deliver).toHaveBeenCalled();
    expect(scheduler.getJob(created.job!.id)?.lastRunAt).toBeDefined();
    scheduler.stopAll();
    scheduler.close();
  });

  it("supports an approval resolver for ask-mode job creation", async () => {
    const approval = vi.fn(async () => true);
    const { scheduler } = makeScheduler(
      { capabilities: { "scheduler.cronWrite": { enabled: true } } },
      approval
    );
    const res = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "approved",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(approval).toHaveBeenCalled();
    expect(res.created).toBe(true);
    scheduler.close();
  });

  it("blocks delete, enable/disable, and trigger while scheduler.cronWrite is OFF", async () => {
    const { scheduler, policy, executeJob } = makeScheduler({
      capabilities: { "scheduler.cronWrite": { enabled: true, approval: "allow" } },
    });
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "gated-ops",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(created.created).toBe(true);
    const id = created.job!.id;

    policy.updateSettings(
      applySettingsPatch(
        policy.getSettings(),
        { capabilities: { "scheduler.cronWrite": { enabled: false } } },
        dir
      )
    );

    const disabled = await scheduler.setEnabled(id, false);
    expect(disabled.updated).toBe(false);
    expect(disabled.blockedReason).toContain("scheduler.cronWrite");
    expect(scheduler.getJob(id)?.enabled).toBe(true);

    const triggered = await scheduler.triggerJob(id);
    expect(triggered.executed).toBe(false);
    expect(triggered.blockedReason).toContain("scheduler.cronWrite");
    expect(executeJob).not.toHaveBeenCalled();

    const deleted = await scheduler.deleteJob(id);
    expect(deleted.deleted).toBe(false);
    expect(deleted.blockedReason).toContain("scheduler.cronWrite");
    expect(scheduler.listJobs()).toHaveLength(1);
    scheduler.close();
  });

  it("routes delete, enable/disable, and trigger through the approval resolver in ask mode", async () => {
    const seen: string[] = [];
    const approval = vi.fn(async (req: { toolName: string }) => {
      seen.push(req.toolName);
      return true;
    });
    const { scheduler } = makeScheduler(
      { capabilities: { "scheduler.cronWrite": { enabled: true } } },
      approval
    );
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "ask-ops",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(created.created).toBe(true);
    const id = created.job!.id;

    expect((await scheduler.setEnabled(id, false)).updated).toBe(true);
    expect((await scheduler.setEnabled(id, true)).updated).toBe(true);
    const trigger = await scheduler.triggerJob(id);
    expect(trigger.executed).toBe(true);
    expect((await scheduler.deleteJob(id)).deleted).toBe(true);

    expect(seen).toEqual([
      "cron.create",
      "cron.setEnabled",
      "cron.setEnabled",
      "cron.trigger",
      "cron.delete",
    ]);
    scheduler.close();
  });

  it("honors skipPolicy on setEnabled after the runtime has approved it", async () => {
    const seen: string[] = [];
    const approval = vi.fn(async (req: { toolName: string }) => {
      seen.push(req.toolName);
      return true;
    });
    const { scheduler } = makeScheduler(
      { capabilities: { "scheduler.cronWrite": { enabled: true } } },
      approval
    );
    const created = await scheduler.createJob({
      agentId: "primary",
      sessionId: "s1",
      name: "skip-set-enabled",
      cronExpr: "0 2 * * *",
      prompt: "p",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect(created.created).toBe(true);
    const result = await scheduler.setEnabled(created.job!.id, false, {
      agentId: "primary",
      sessionId: "s1",
      skipPolicy: true,
    });
    expect(result.updated).toBe(true);
    expect(seen).toEqual(["cron.create"]);
    scheduler.close();
  });
});
