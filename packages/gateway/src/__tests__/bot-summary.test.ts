import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfileStore } from "@vanta-prime/agents";
import { BotSummary, page, unread } from "../botSummary.js";
import { BotRuns } from "../botRuns.js";

it("pages only projected identities and persists per-thread read markers", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "summary-"));
  const store = new AgentProfileStore({ workspaceRoot });
  try {
    for (const id of ["alpha", "beta"])
      store.bots.create({ templateId: "writing-coach", operationId: id, profile: { id } });
    const summary = new BotSummary(store, new BotRuns());
    const first = summary.fleet({ limit: 1 });
    expect(first.next).toBe(1);
    expect(first.bots[0]).not.toHaveProperty("systemPrompt");
    expect(summary.fleet({ offset: first.next, limit: 1 }).bots[0]?.botId).not.toBe(
      first.bots[0]?.botId
    );
    expect(() => summary.fleet({ limit: 65 })).toThrow();
    expect(() => page([], -1)).toThrow();
    const event = { runId: "run", status: "completed", timestamp: 10, sessionId: "one" };
    summary.record("alpha", event);
    summary.read("alpha", "two");
    const check = () =>
      new BotSummary(store, new BotRuns()).fleet({}).bots.find((b) => b.botId === "alpha")?.unread;
    expect(check()).toBe(true);
    summary.read("alpha", "one");
    expect(check()).toBe(false);
    expect(unread([event], [{ timestamp: 9 }])).toBe(true);
    expect(unread([event], [{ timestamp: 10 }])).toBe(false);
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
it("fails orphaned runs, releases admission and seals the timeout event", async () => {
  vi.useFakeTimers();
  try {
    const changed = vi.fn();
    const runs = new BotRuns(changed, 100);
    const run = runs.start("alpha", "thread", "message", () => new Promise(() => {}));
    expect(runs.active("alpha")).toHaveLength(1);
    expect(runs.active("beta")).toEqual([]);
    await vi.advanceTimersByTimeAsync(101);
    await run.done;
    expect(runs.active("alpha")).toEqual([]);
    expect(runs.read("alpha", "thread", run.events.identity.runId)).toMatchObject({
      status: "failed",
      reason: "Run timed out",
    });
    run.events.emit("chat.delta");
    expect(run.events.replay().events.at(-1)).toMatchObject({ type: "chat.failed" });
    expect(changed).toHaveBeenLastCalledWith(
      "alpha",
      expect.objectContaining({ status: "failed" })
    );
    await runs.start("alpha", "thread", "next", async () => true).done;
    await runs.close();
  } finally {
    vi.useRealTimers();
  }
});

it("recovers the scoped text after replay cursor expiry", async () => {
  const runs = new BotRuns();
  const run = runs.start("alpha", "thread", "message", async (events) => {
    for (let i = 0; i < 300; i++) events.emit("chat.delta", { delta: "a" });
  });
  await run.done;
  expect(runs.read("alpha", "thread", run.events.identity.runId)).toMatchObject({
    resyncRequired: true,
    partial: "a".repeat(300),
  });
  expect(() => runs.read("beta", "thread", run.events.identity.runId)).toThrow();
});
