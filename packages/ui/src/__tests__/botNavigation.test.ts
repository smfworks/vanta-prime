import { it, expect } from "vitest";
import { botHref } from "../botNavigation.js";
import { parseRoute } from "../router.js";
it("keeps thread identifiers out of operator sessions", () => {
  const r = parseRoute(botHref("alpha", "chat", "thread:1"));
  expect(r.workspace).toEqual({ kind: "bot", botId: "alpha", tab: "chat", thread: "thread:1" });
  expect(r.sessionId).toBeUndefined();
  expect(parseRoute("#/bots/../chat").workspace).toBeUndefined();
});
