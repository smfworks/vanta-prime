import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ObservabilityStore,
  estimateCostUsd,
  sanitizeAttributes,
} from "../index.js";

let workspace: string;
let store: ObservabilityStore;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-observe-"));
  store = new ObservabilityStore({ workspaceRoot: workspace });
});

afterEach(() => {
  store.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("observability store", () => {
  it("records parent and child spans for a run timeline", () => {
    const parent = store.recordSpan({
      runId: "run-alpha",
      agentId: "ops",
      component: "gateway",
      operation: "agents.routes.resolve",
      status: "ok",
      startedAt: "2026-12-22T00:00:00.000Z",
      endedAt: "2026-12-22T00:00:00.012Z",
      attributes: { topic: "status" },
    });
    const child = store.recordSpan({
      runId: "run-alpha",
      parentSpanId: parent.spanId,
      agentId: "ops",
      component: "agent-bus",
      operation: "agents.send",
      status: "ok",
      startedAt: "2026-12-22T00:00:00.013Z",
      endedAt: "2026-12-22T00:00:00.020Z",
    });

    const listed = store.listSpans({ runId: "run-alpha" });
    expect(listed.map((span) => span.spanId)).toEqual([parent.spanId, child.spanId]);
    expect(listed[1]?.parentSpanId).toBe(parent.spanId);
    expect(listed[0]?.durationMs).toBe(12);

    const run = store.getRun("run-alpha");
    expect(run.spans).toHaveLength(2);
    expect(store.listSpans({ agentId: "ops" })).toHaveLength(2);
    expect(
      store.listSpans({
        since: "2026-12-22T00:00:00.013Z",
        until: "2026-12-22T00:00:00.020Z",
      })
    ).toHaveLength(1);
  });

  it("rolls up token and cost totals by agent, model, provider, and window", () => {
    store.recordUsage({
      runId: "run-alpha",
      agentId: "ops",
      provider: "local-chat",
      model: "alpha-model",
      inputTokens: 1000,
      outputTokens: 250,
      cachedTokens: 100,
      recordedAt: "2026-12-22T01:00:00.000Z",
    });
    store.recordUsage({
      runId: "run-beta",
      agentId: "research",
      provider: "local-chat",
      model: "beta-model",
      inputTokens: 400,
      outputTokens: 50,
      recordedAt: "2026-12-22T02:00:00.000Z",
    });
    store.recordUsage({
      runId: "run-gamma",
      agentId: "ops",
      provider: "backup-chat",
      model: "alpha-model",
      inputTokens: 10,
      outputTokens: 10,
      estimatedCostUsd: 0.42,
      recordedAt: "2026-12-21T23:00:00.000Z",
    });

    const all = store.usageSummary();
    expect(all.totals.records).toBe(3);
    expect(all.byAgent.map((row) => row.key)).toEqual(["ops", "research"]);
    expect(all.byModel.map((row) => row.key)).toEqual(["alpha-model", "beta-model"]);
    expect(all.byProvider.map((row) => row.key)).toEqual(["backup-chat", "local-chat"]);

    const windowed = store.usageSummary({
      agentId: "ops",
      since: "2026-12-22T00:00:00.000Z",
      until: "2026-12-22T03:00:00.000Z",
    });
    expect(windowed.totals.records).toBe(1);
    expect(windowed.totals.inputTokens).toBe(1000);
    expect(windowed.totals.estimatedCostUsd).toBe(
      estimateCostUsd({ inputTokens: 1000, outputTokens: 250, cachedTokens: 100 })
    );
  });

  it("redacts secrets and omits binary or image payloads from span attributes", () => {
    const fixtureSecret = ["fixture", "secret", "value"].join("-");
    const sanitized = sanitizeAttributes({
      topic: "status",
      apiKey: fixtureSecret,
      authorization: fixtureSecret,
      imageBytes: Buffer.from("not-an-image"),
      nested: { token: "gateway-secret-value", note: "keep" },
      dataUri: "data:image/png;base64,aaaa",
    });
    expect(sanitized.apiKey).toBe("[redacted]");
    expect(sanitized.authorization).toBe("[redacted]");
    expect(sanitized.imageBytes).toBe("[redacted]");
    expect(sanitized.dataUri).toBe("[redacted]");
    expect(sanitizeAttributes({ preview: "data:image/png;base64,aaaa" }).preview).toBe(
      "[omitted]"
    );
    expect(sanitized.nested).toEqual({ token: "[redacted]", note: "keep" });

    const span = store.recordSpan({
      runId: "run-safe",
      component: "runtime",
      operation: "agent.prompt",
      status: "ok",
      attributes: {
        prompt: "token=supersecretvalue",
        authorization: fixtureSecret,
        image: Buffer.from([1, 2, 3, 4]),
      },
    });
    const stored = JSON.stringify(span.attributes);
    expect(stored).not.toContain("supersecretvalue");
    expect(stored).not.toContain(fixtureSecret);
    expect(span.attributes.authorization).toBe("[redacted]");
    expect(span.attributes.image).toBe("[redacted]");
  });
});
