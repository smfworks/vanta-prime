import { it, expect } from "vitest";
import { replay } from "../botEventStore.js";
it("rejects deltas from other bots, sessions and runs", () => {
  const run = { botId: "alpha", sessionId: "thread", runId: "r" };
  const event = { ...run, type: "chat.delta", sequence: 1, payload: { delta: "text" } };
  expect(
    replay(run, [
      event,
      { ...event, botId: "beta" },
      { ...event, sessionId: "new" },
      { ...event, runId: "other" },
    ])
  ).toBe("text");
});
