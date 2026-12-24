import { it, expect } from "vitest";
import { BotRuns } from "../botRuns.js";
import { BotEvents } from "../botEvents.js";
it("cancels only a matching tuple and emits one terminal event", async () => {
  const runs = new BotRuns();
  const a = runs.start(
    "alpha",
    "first",
    "one",
    async (_, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve("")))
  );
  const b = runs.start("beta", "second", "one", async (events) => {
    events.emit("chat.delta", "second");
    return "done";
  });
  await Promise.resolve();
  const id = a.events.identity.runId;
  expect(() => runs.read("beta", "first", id, true)).toThrow();
  expect(() => runs.read("alpha", "second", id, true)).toThrow();
  runs.read("alpha", "first", id, true);
  await Promise.all([a.done, b.done]);
  expect(a.status).toBe("cancelled");
  expect(b.status).toBe("completed");
  expect(a.events.replay().events).toHaveLength(2);
  expect(JSON.stringify(a.events.replay())).not.toContain("second");
  expect(b.events.replay(1)).toEqual(b.events.replay(1));
  expect(b.events.replay(3).events).toEqual([]);
});
it("requires resync for expired cursors", () => {
  const events = new BotEvents({ botId: "alpha", sessionId: "s", runId: "r" });
  for (let i = 0; i < 257; i++) events.emit("chat.delta", i);
  expect(events.replay().resyncRequired).toBe(true);
  expect(events.replay(256).events).toMatchObject([{ sequence: 257, version: 1 }]);
});
