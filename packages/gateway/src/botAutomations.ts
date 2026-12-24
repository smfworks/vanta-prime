import { randomUUID } from "node:crypto";
import { BotError, type AgentProfileStore } from "@vanta-prime/agents";
import {
  acceptsEvent,
  automationDue,
  schedulePreview,
  type BotAutomation,
} from "@vanta-prime/scheduler";
import { resolveBotScope, requiredString, mismatch } from "./botScope.js";
import { BotEvents } from "./botEvents.js";
type History = {
  id: string;
  jobId: string;
  botId: string;
  revision: number;
  status: string;
  startedAt: string;
  duration?: number;
  events?: object[];
};
export class BotAutomations {
  private active = new Set<string>();
  private timer = setInterval(() => this.tick(), 1000).unref();
  constructor(
    private store: AgentProfileStore,
    private execute: (job: BotAutomation, ancestry: string[]) => Promise<void>
  ) {}
  close() {
    clearInterval(this.timer);
  }
  private list(owner: string) {
    return this.store.bindings.list<BotAutomation>(owner, "job");
  }
  private history(owner: string) {
    return this.store.bindings.list<History>(owner, "history");
  }
  private tick() {
    for (const profile of this.store.list())
      for (const job of this.list(profile.id)) {
        if (!job.enabled || !automationDue(job.nextRunAt)) continue;
        const scheduled = job.nextRunAt!;
        job.nextRunAt = schedulePreview(job.trigger).dates[0];
        this.store.bindings.save(profile.id, "job", job.id, job);
        void this.trigger(job, scheduled, []).catch(() => {});
      }
  }
  event(
    botId: string,
    type: string,
    id: string,
    fields: Record<string, string>,
    ancestry: string[]
  ) {
    for (const job of this.list(botId))
      if (acceptsEvent(job, { botId, type, fields, ancestry }))
        void this.trigger(job, id, ancestry).catch(() => {});
  }
  private async trigger(job: BotAutomation, id: string, ancestry: string[]) {
    const { botId } = job;
    resolveBotScope(this.store, botId);
    const prior = this.history(botId).find((h) => h.id === id && h.jobId === job.id);
    if (prior) return prior;
    if (!job.enabled || this.active.has(job.id) || this.active.size >= 4)
      throw new BotError("BOT_RUN_CONFLICT", "Automation unavailable.");
    this.active.add(job.id);
    const start = Date.now();
    const row: History = {
      id,
      jobId: job.id,
      botId,
      revision: this.store.bots.metadata(botId).revision,
      status: "running",
      startedAt: new Date().toISOString(),
    };
    const events = new BotEvents({ botId, sessionId: job.id, runId: randomUUID() });
    const key = JSON.stringify([job.id, id]);
    try {
      events.emit("automation.started", { jobId: job.id });
      if (!this.store.bindings.claim(botId, "history", key, row))
        return this.history(botId).find((h) => h.id === id && h.jobId === job.id);
      await Promise.resolve();
      resolveBotScope(this.store, botId);
      const current = this.list(botId).find((j) => j.id === job.id);
      if (!current?.enabled || current.revision !== job.revision)
        throw new Error("Job changed");
      await this.execute(current, [...ancestry, job.id]);
      row.status = "completed";
    } catch {
      row.status = "failed";
    } finally {
      this.active.delete(job.id);
    }
    events.emit("automation." + row.status);
    row.events = events.replay().events;
    row.duration = Date.now() - start;
    this.store.bindings.save(botId, "history", key, row);
    return row;
  }
  handle(method: string, botId: string, p: Record<string, unknown>) {
    const jobs = this.list(botId);
    if (method === "automations.list") return { jobs };
    if (method === "automations.preview")
      return schedulePreview(p.trigger as BotAutomation["trigger"]);
    const old =
      method === "automations.create"
        ? undefined
        : jobs.find((j) => j.id === (p.jobId ?? p.id));
    if (method !== "automations.create" && !old) return mismatch();
    if (method === "automations.history")
      return { history: this.history(botId).filter((h) => h.jobId === old!.id) };
    if (method === "automations.delete") {
      this.store.bindings.save(botId, "job", old!.id);
      return { removed: true };
    }
    resolveBotScope(this.store, botId);
    if (method === "automations.trigger")
      return this.trigger(old!, requiredString(p.operationId ?? randomUUID()), []);
    if (p.expectedRevision !== undefined && old?.revision !== p.expectedRevision)
      throw new BotError("BOT_REVISION_CONFLICT", "Job changed.");
    const trigger = (p.trigger ?? old?.trigger) as BotAutomation["trigger"];
    const action = (p.action ?? old?.action) as BotAutomation["action"];
    if (action.kind === "prompt") requiredString(action.prompt);
    else if (action.kind === "workflow") {
      const id = requiredString(action.workflowId);
      if (
        !this.store.bindings
          .list<{ workflowId: string; enabled: boolean }>(botId, "workflow")
          .some((b) => b.enabled && b.workflowId === id)
      )
        return mismatch();
    } else throw new Error("Invalid action");
    const enabled = p.enabled ?? old?.enabled ?? true;
    if (typeof enabled !== "boolean") throw new Error("Invalid enabled");
    const job: BotAutomation = {
      botId,
      id: old?.id ?? randomUUID(),
      name: requiredString(p.name ?? old?.name),
      trigger,
      action,
      enabled,
      revision: (old?.revision ?? 0) + 1,
      nextRunAt: schedulePreview(trigger).dates[0],
    };
    this.store.bindings.save(botId, "job", job.id, job);
    return job;
  }
}
