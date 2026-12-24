import { randomUUID } from "node:crypto";
import { BotError } from "@vanta-prime/agents";
import { BotEvents } from "./botEvents.js";
import { mismatch } from "./botScope.js";
type Run = {
  events: BotEvents;
  controller: AbortController;
  status: string;
  result?: unknown;
  done: Promise<void>;
  key?: string;
};
export class BotRuns {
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
        if (run.events.identity.sessionId === sessionId)
          throw new BotError("BOT_RUN_CONFLICT", "Session busy.");
        active++;
      }
    }
    if (active >= 32) throw new BotError("BOT_RUN_CONFLICT", "Run limit reached.");
    const runId = randomUUID();
    const events = new BotEvents({ botId, sessionId, runId });
    const controller = new AbortController();
    const run: Run = {
      events,
      controller,
      status: "running",
      key,
      done: Promise.resolve(),
    };
    this.runs.set(runId, run);
    if (this.runs.size > 512)
      for (const [id, entry] of this.runs)
        if (entry.status !== "running") {
          this.runs.delete(id);
          break;
        }
    events.emit(family + ".started");
    run.done = Promise.resolve().then(async () => {
      try {
        controller.signal.throwIfAborted();
        const result = await execute(events, controller.signal);
        controller.signal.throwIfAborted();
        run.result = result;
        run.status = "completed";
      } catch {
        run.status = controller.signal.aborted ? "cancelled" : "failed";
      }
      events.emit(family + "." + run.status, run.result);
    });
    return run;
  }
  read(botId: string, sessionId: string, runId: string, cancel = false, after = 0) {
    const run = this.runs.get(runId);
    if (
      !run ||
      run.events.identity.botId !== botId ||
      run.events.identity.sessionId !== sessionId
    )
      return mismatch();
    if (cancel && run.status === "running") run.controller.abort();
    return {
      ...run.events.identity,
      status: run.status,
      result: run.result,
      ...run.events.replay(after),
    };
  }
  async close() {
    for (const r of this.runs.values()) r.controller.abort();
    await Promise.all([...this.runs.values()].map((r) => r.done));
  }
}
