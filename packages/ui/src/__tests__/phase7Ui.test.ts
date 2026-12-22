import { describe, expect, it } from "vitest";
import {
  agentStatusLabel,
  buildWaterfall,
  costLabel,
  enabledCapabilityGrants,
  formatDuration,
  formatUsd,
  keyStatusLabel,
  loadTimeline,
  shortDigest,
  spanError,
  spanTone,
  summarizeTraces,
  verificationLabel,
  type TimelineSpanView,
} from "../phase7Ui.js";

describe("phase 7 operator console helpers", () => {
  it("lists enabled capability grants and agent status", () => {
    expect(
      enabledCapabilityGrants({
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: false, approval: "ask" },
      })
    ).toEqual(["filesystem.readWorkspace:allow"]);
    expect(agentStatusLabel(true)).toBe("enabled");
    expect(agentStatusLabel(false)).toBe("disabled");
  });

  it("maps span, key, and verification labels", () => {
    expect(spanTone("ok")).toBe("verified");
    expect(spanTone("denied")).toBe("warn");
    expect(spanTone("error")).toBe("block");
    expect(keyStatusLabel(false)).toBe("active");
    expect(keyStatusLabel(true)).toBe("revoked");
    expect(verificationLabel(null)).toBe("not verified");
    expect(
      verificationLabel({
        ok: true,
        code: "INDEX_VERIFY_OK",
        verifiedAt: "2026-12-22T00:00:00.000Z",
      })
    ).toContain("verified");
    expect(formatUsd(0.00125)).toBe("$0.001250");
    expect(shortDigest("a".repeat(64))).toBe("aaaaaaaaaaaa…");
  });
});

const span = (
  spanId: string,
  startMs: number,
  durationMs: number,
  patch: Partial<TimelineSpanView> = {}
): TimelineSpanView => ({
  spanId,
  runId: "run-1",
  parentSpanId: null,
  agentId: "operator",
  component: "runtime",
  operation: spanId,
  status: "ok",
  startedAt: new Date(startMs).toISOString(),
  endedAt: new Date(startMs + durationMs).toISOString(),
  durationMs,
  ...patch,
});

describe("traces and cost", () => {
  it("never shows a missing cost as zero", () => {
    for (const missing of [undefined, null, Number.NaN]) expect(formatUsd(missing)).toBe("unknown");
    expect(formatUsd(0)).toBe("$0.000000");
    const totals = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    expect(costLabel(null)).toBe("unknown");
    expect(costLabel({ ...totals, estimatedCostUsd: 0, records: 0 })).toBe("unknown");
    expect(costLabel({ ...totals, records: 2 })).toBe("unknown");
    expect(costLabel({ ...totals, estimatedCostUsd: 0.5, records: 1 })).toBe("$0.500000");
  });

  it("formats durations", () => {
    expect([0, 999, 1000, 1234, 61_500].map(formatDuration)).toEqual([
      "0 ms",
      "999 ms",
      "1 s",
      "1.234 s",
      "61.5 s",
    ]);
    expect(formatDuration(null)).toBe("unknown");
  });

  it("nests spans under their parents on one time axis", () => {
    const { rows, durationMs } = buildWaterfall([
      span("late", 600, 400, { parentSpanId: "root" }),
      span("grandchild", 300, 100, { parentSpanId: "early" }),
      span("early", 200, 300, { parentSpanId: "root" }),
      span("root", 0, 1000),
      span("orphan", 900, 100, { parentSpanId: "gone" }),
    ]);
    expect(durationMs).toBe(1000);
    expect(rows.map((row) => [row.span.spanId, row.depth, row.offsetPct, row.widthPct])).toEqual([
      ["root", 0, 0, 100],
      ["early", 1, 20, 30],
      ["grandchild", 2, 30, 10],
      ["late", 1, 60, 40],
      ["orphan", 0, 90, 10],
    ]);
  });

  it("survives circular parents, single instants and running spans", () => {
    const loop = buildWaterfall([
      span("a", 0, 10, { parentSpanId: "b" }),
      span("b", 5, 10, { parentSpanId: "a" }),
    ]);
    expect(loop.rows.map((row) => row.span.spanId)).toEqual(["a", "b"]);
    expect(buildWaterfall([span("instant", 0, 0)]).rows[0]).toMatchObject({
      offsetPct: 0,
      widthPct: 100,
    });
    const running = buildWaterfall([
      span("root", 0, 100),
      span("open", 50, 0, { endedAt: null, durationMs: null }),
    ]);
    expect(running.rows[1]).toMatchObject({ durationMs: null, offsetPct: 50, widthPct: 50 });
    expect(buildWaterfall([])).toEqual({ rows: [], durationMs: 0 });
  });

  it("shows a recorded error, and says when there is none", () => {
    expect(spanError(span("a", 0, 1))).toBeNull();
    expect(spanError(span("a", 0, 1, { status: "error", attributes: { error: "Timed out" } }))).toBe(
      "Timed out"
    );
    expect(spanError(span("a", 0, 1, { status: "error" }))).toContain("no recorded message");
  });

  it("summarises runs, most recently active first", () => {
    const traces = summarizeTraces([
      span("run", 0, 0, { runId: "old" }),
      span("agent.prompt", 9_000, 50, { runId: "old", status: "error", parentSpanId: "run" }),
      span("cron.trigger", 5_000, 10, { runId: "new" }),
    ]);
    expect(traces.map((trace) => [trace.runId, trace.title, trace.status])).toEqual([
      ["old", "agent.prompt", "error"],
      ["new", "cron.trigger", "ok"],
    ]);
  });

  it("reads the timeline to its end, because the oldest spans come first", async () => {
    const all = Array.from({ length: 1_200 }, (_, index) => span(`s${index}`, index * 10, 1));
    const loaded = await loadTimeline(async ({ limit, since }) =>
      all.filter((row) => !since || row.startedAt >= since).slice(0, limit)
    );
    expect(loaded).toHaveLength(1_200);
  });
});
