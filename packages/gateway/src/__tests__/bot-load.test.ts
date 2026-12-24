import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfileStore } from "@vanta-prime/agents";
import { BotSummary } from "../botSummary.js";
import { BotRuns } from "../botRuns.js";
import { BotEvents } from "../botEvents.js";

it("bounds replay by count, snapshot length and serialized bytes", () => {
  const events = new BotEvents({ botId: "review", sessionId: "thread", runId: "run" });
  for (let i = 0; i < 512; i++) events.emit("chat.delta", { delta: "a".repeat(256) });
  expect(events.replay(256).events).toHaveLength(256);
  expect(events.replay().partial).toHaveLength(65536);
  events.emit("chat.delta", { delta: "b".repeat(1024 * 1024) });
  expect(events.replay(512).resyncRequired).toBe(true);
  events.finish("chat.completed");
  expect(events.replay(513).events).toHaveLength(1);
});

it("pages a growing fleet without duplicating bots or retaining stale activity", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "fleet-"));
  const store = new AgentProfileStore({ workspaceRoot });
  try {
    const summary = new BotSummary(store, new BotRuns());
    let count = 0;
    for (const size of [1, 10, 50, 200]) {
      while (count < size) {
        const id = "review-" + ++count;
        store.bots.create({ operationId: id, templateId: "writing-coach", profile: { id } });
      }
      const ids = new Set<string>();
      for (let offset = 0; offset < size; offset += 32) {
        const page = summary.fleet({ offset });
        expect(page.total).toBe(size);
        expect(page.bots.length).toBeLessThanOrEqual(32);
        page.bots.forEach((bot) => ids.add(bot.botId));
      }
      expect(ids.size).toBe(size);
    }
    for (let timestamp = 0; timestamp < 140; timestamp++)
      summary.record("review-1", { timestamp, sessionId: "thread", runId: String(timestamp), status: "completed" });
    expect(summary.activity("review-1")).toHaveLength(128);
    expect(summary.activity("review-1")[0]?.timestamp).toBe(139);
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

it("isolates retained frames from mutation and expires unencodable events", () => {
  const events = new BotEvents({ botId: "review", sessionId: "thread", runId: "run" });
  const payload = { delta: "original" };
  events.emit("chat.delta", payload);
  payload.delta = "edited";
  expect(events.replay().events[0]).toMatchObject({ payload: { delta: "original" } });
  events.emit("tool.result", 1n);
  events.finish("chat.completed");
  expect(events.replay().resyncRequired).toBe(true);
  expect(events.replay(2).events).toMatchObject([{ type: "chat.completed" }]);
});
