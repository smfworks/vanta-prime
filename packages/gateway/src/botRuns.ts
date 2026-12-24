import { randomUUID } from "node:crypto";
import { BotError } from "@vanta-prime/agents";
import { BotEvents } from "./botEvents.js";
import { mismatch } from "./botScope.js";
import type { Activity } from "./botSummary.js";
type Run = {
  events: BotEvents;
  controller: AbortController;
  status: string;
  result?: unknown;
  done: Promise<void>;
  family: string;
  reason?: string;
  key?: string;
};
export class BotRuns {
  constructor(
    private changed: (id: string, event?: Activity) => void = () => {},
    private timeoutMs = 30 * 60_000
  ) {}
  active(id: string) {
    return [...this.runs.values()]
      .filter((r) => r.status === "running" && r.events.identity.botId === id)
      .map((r) => ({ ...r.events.identity, family: r.family }));
  }
  private runs = new Map<string, Run>();
  start(
    botId: string,
    sessionId: string,
    messageId: string,
    execute: (events: BotEvents, signal: AbortSignal) => Promise<unknown>,
    family = "chat"
  ) {
    const key = JSON.stringify([botId, sessionId, messageId, family]);
    let active = 0;
    for (const run of this.runs.values()) {
      if (run.key === key) return run;
      if (run.status === "running") {
        if (run.events.identity.botId === botId && run.events.identity.sessionId === sessionId)
          throw new BotError("BOT_RUN_CONFLICT", "Session busy.");
        active++;
      }
    }
    if (active >= 32) throw new BotError("BOT_RUN_CONFLICT", "Run limit reached.");
    const runId = randomUUID();
    const events = new BotEvents({ botId, sessionId, runId });
    const controller = new AbortController();
    let finish!: () => void;
    const run: Run = {
      events,
      family,
      controller,
      status: "running",
      key,
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    this.runs.set(runId, run);
    if (this.runs.size > 512)
      for (const [id, entry] of this.runs)
        if (entry.status !== "running") {
          this.runs.delete(id);
          break;
        }
    events.emit(family + ".started");
    this.changed(botId);
    // A provider can ignore abort. Settle the public run independently and seal replay.
    const terminal = (status: string) => {
      if (run.status !== "running") return;
      clearTimeout(timer);
      run.status = status;
      events.finish(family + "." + status, run.reason ? { reason: run.reason } : run.result);
      finish();
      this.changed(botId, {
        sessionId,
        runId,
        status,
        timestamp: Date.now(),
        reason: run.reason,
        family,
      });
    };
    const timer = setTimeout(() => {
      run.reason = "Run timed out";
      terminal("failed");
      controller.abort();
    }, this.timeoutMs);
    timer.unref();
    void Promise.resolve().then(async () => {
      try {
        controller.signal.throwIfAborted();
        const result = await execute(events, controller.signal);
        controller.signal.throwIfAborted();
        run.result = result;
        terminal("completed");
      } catch {
        terminal(controller.signal.aborted ? "cancelled" : "failed");
      }
    });
    return run;
  }
  read(botId: string, sessionId: string, runId: string, cancel = false, after = 0) {
    const run = this.runs.get(runId);
    if (!run || run.events.identity.botId !== botId || run.events.identity.sessionId !== sessionId)
      return mismatch();
    if (run.family !== "chat") return mismatch();
    if (cancel && run.status === "running") run.controller.abort();
    return {
      ...run.events.identity,
      status: run.status,
      reason: run.reason,
      result: run.result,
      ...(run.status === "cancelled" ? { partial: run.events.snapshot() } : {}),
      ...run.events.replay(after),
    };
  }
  stop(botId: string) {
    for (const run of this.runs.values()) {
      if (run.status === "running" && run.events.identity.botId === botId) run.controller.abort();
    }
  }
  async close() {
    for (const r of this.runs.values()) r.controller.abort();
    await Promise.all([...this.runs.values()].map((r) => r.done));
  }
}
