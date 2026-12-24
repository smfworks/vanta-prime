import { it, expect } from "vitest";
import { matches, status } from "../botSelectors.js";
import type { Bot } from "../botStore.js";
it("searches role and tags and derives working only from active records", () => {
  const bot = {
    identity: { tags: ["Reports"], role: "Writer" },
    active: [],
    status: "paused",
  } as unknown as Bot;
  expect(matches(bot, "report", "paused")).toBe(true);
  expect(matches(bot, "writer", "working")).toBe(false);
  expect(status({ ...bot, active: [{ botId: "alpha", sessionId: "one", runId: "run" }] })).toBe(
    "working"
  );
});
