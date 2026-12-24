import { it, expect } from "vitest";
import { reconcile } from "../chatStreaming.js";
it("ignores duplicate or foreign deltas and restores expired cursors", () => {
  const run = { botId: "a", sessionId: "s", runId: "r" };
  const e = { ...run, sequence: 2, type: "chat.delta", payload: { delta: "x" } };
  const batch = {
    cursor: 3,
    resyncRequired: false,
    events: [e, { ...e, sequence: 1 }, { ...e, sessionId: "b", sequence: 3 }],
  };
  expect(reconcile(run, 1, "a", batch).text).toBe("ax");
  expect(reconcile(run, 3, "ax", batch).text).toBe("ax");
  expect(reconcile(run, 0, "", { ...batch, resyncRequired: true, partial: "snapshot" }).text).toBe(
    "snapshot"
  );
});
