import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      }
    });
  }

  static connect(port: number, token: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
    return new Promise((resolve, reject) => {
      ws.once("open", () => resolve(new TestClient(ws)));
      ws.once("error", reject);
    });
  }

  rpc(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

let workspace: string | undefined;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;

afterEach(async () => {
  client?.close();
  client = undefined;
  if (handle) {
    await handle.close();
    handle = undefined;
  }
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
});

async function startGateway(): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-observe-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
    provider: {
      id: "observe-provider",
      complete: async () => ({
        content: "observed turn",
        toolCalls: [],
        usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
      }),
    },
    model: "observe-model",
  });
  client = await TestClient.connect(handle.port, TOKEN);
  return client;
}

describe("gateway observability RPCs", () => {
  it("records routing and messaging spans, usage, and summaries", async () => {
    const c = await startGateway();
    await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Sender.",
      systemPrompt: "Send.",
      messaging: { allowSendTo: ["beta"], allowReceiveFrom: ["beta"] },
    });
    await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Recipient.",
      systemPrompt: "Receive.",
      messaging: { allowSendTo: ["alpha"], allowReceiveFrom: ["alpha"] },
    });
    await c.rpc("agents.routes.set", {
      rules: [
        {
          id: "alpha-default",
          priority: 10,
          match: { default: true },
          targetAgentId: "alpha",
          enabled: true,
        },
      ],
    });

    const resolved = await c.rpc("agents.routes.resolve", {
      origin: "operator",
      topic: "status",
    });
    expect(resolved.error).toBeUndefined();

    const sent = await c.rpc("agents.send", {
      fromAgentId: "alpha",
      toAgentId: "beta",
      payload: { text: "handoff" },
      correlationId: "corr-observe-1",
    });
    expect(sent.error).toBeUndefined();

    const denied = await c.rpc("agents.send", {
      fromAgentId: "alpha",
      toAgentId: "beta",
      payload: "spoof",
      origin: "user",
    });
    expect(denied.error?.message).toMatch(/AGENT_ORIGIN_SPOOF_DENIED/);

    const prompt = await c.rpc("agent.prompt", {
      prompt: "hello observe",
      sessionId: "observe-session",
    });
    expect(prompt.error).toBeUndefined();

    const recorded = await c.rpc("observability.usage.record", {
      runId: "observe-session",
      agentId: "operator",
      provider: "observe-provider",
      model: "observe-model",
      inputTokens: 20,
      outputTokens: 5,
      cachedTokens: 2,
    });
    expect(recorded.error).toBeUndefined();

    const timeline = await c.rpc("observability.timeline.list", {
      runId: "corr-observe-1",
    });
    expect(timeline.error).toBeUndefined();
    const spans = (timeline.result as { spans: Array<{ operation: string; component: string }> })
      .spans;
    expect(spans.some((span) => span.operation === "agents.send")).toBe(true);
    expect(spans.some((span) => span.component === "agent-bus")).toBe(true);

    const listed = await c.rpc("observability.timeline.list", {});
    const allSpans = (
      listed.result as { spans: Array<{ operation: string; status: string }> }
    ).spans;
    expect(allSpans.some((span) => span.operation === "agents.routes.resolve")).toBe(
      true
    );
    expect(allSpans.some((span) => span.status === "denied")).toBe(true);

    const run = await c.rpc("observability.timeline.getRun", {
      runId: "observe-session",
    });
    expect(run.error).toBeUndefined();
    expect(
      (run.result as { spans: unknown[]; usage: unknown[] }).spans.length
    ).toBeGreaterThan(0);

    const summary = await c.rpc("observability.usage.summary", {
      agentId: "operator",
    });
    expect(summary.error).toBeUndefined();
    const totals = (summary.result as { totals: { records: number; inputTokens: number } })
      .totals;
    expect(totals.records).toBeGreaterThanOrEqual(1);
    expect(totals.inputTokens).toBeGreaterThanOrEqual(12);

    const dbPath = path.join(workspace!, "observability.db");
    expect(fs.existsSync(dbPath)).toBe(true);
    const raw = fs.readFileSync(dbPath);
    expect(raw.includes(Buffer.from("supersecret"))).toBe(false);
  });
});
