import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import type { LlmProvider } from "@vanta-prime/runtime";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";
const CITED =
  "Records are kept for seven years under the retention standard [SRC-001].";
const SOURCE_TEXT = "Records are kept for seven years under the retention standard.";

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

  static connect(port: number): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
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

function listen(): Promise<{ server: http.Server; url: string; bodies: string[] }> {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to bind mock channel."));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}`, bodies });
    });
    server.on("error", reject);
  });
}

let workspace: string | undefined;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;
let server: http.Server | undefined;

afterEach(async () => {
  client?.close();
  client = undefined;
  if (handle) {
    await handle.close();
    handle = undefined;
  }
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  }
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
});

describe("gateway scheduler history and regulatory delivery", () => {
  it("exposes run history and blocks unverified regulatory output before the channel", async () => {
    const mock = await listen();
    server = mock.server;
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-scheduler-"));
    fs.writeFileSync(
      path.join(workspace, "channels.json"),
      JSON.stringify({
        channels: [
          {
            id: "ops-webhook",
            adapter: "webhook",
            recipientAllowlist: ["ops-room"],
            allowedCapabilities: [],
            outboundUrl: `${mock.url}/hooks/report`,
            declaredHosts: ["127.0.0.1"],
            secretRef: "none",
          },
        ],
      })
    );
    const drafts = [CITED, "Records are kept forever."];
    const provider: LlmProvider = {
      id: "mock",
      complete: async () => ({ content: drafts.shift() ?? "Records are kept forever.", toolCalls: [] }),
    };
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider,
      model: "mock-model",
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);

    for (const key of ["filesystem.writeWorkspace", "scheduler.cronWrite", "channels.externalSend"]) {
      const enabled = await client.rpc("settings.setCapability", {
        key,
        enabled: true,
        approval: "allow",
      });
      expect(enabled.error).toBeUndefined();
    }

    const ingested = await client.rpc("sources.ingest", {
      id: "SRC-001",
      title: "Records Retention Standard",
      text: SOURCE_TEXT,
      uri: "file:///corpus/retention.txt",
    });
    expect(ingested.error).toBeUndefined();

    const created = await client.rpc("cron.create", {
      name: "regulatory-report",
      cronExpr: "0 2 * * *",
      prompt: "How long are records kept?",
      regulatoryMode: true,
      missedRunPolicy: "skip",
      deliverTo: { channelId: "ops-webhook", recipient: "ops-room" },
    });
    expect(created.error).toBeUndefined();
    const jobId = (created.result as { job: { id: string } }).job.id;

    const triggered = await client.rpc("cron.trigger", { id: jobId });
    expect(triggered.error).toBeUndefined();
    expect(triggered.result).toMatchObject({ executed: true, delivered: true });
    expect(mock.bodies).toHaveLength(1);
    expect(mock.bodies[0]).toContain("[SRC-001]");
    expect(mock.bodies[0]).toContain("ops-room");

    const history = await client.rpc("scheduler.history", {
      jobId,
      status: "succeeded",
      limit: 10,
    });
    const runs = (history.result as { runs: Array<{ auditEntryHash?: string; citationCount: number }> })
      .runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]?.citationCount).toBeGreaterThan(0);
    expect(runs[0]?.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);

    const receipts = await client.rpc("scheduler.receipts", { jobId });
    const receiptRows = (
      receipts.result as { receipts: Array<{ host: string; auditEntryHash?: string; receiptId: string }> }
    ).receipts;
    expect(receiptRows).toHaveLength(1);
    expect(receiptRows[0]?.host).toBe("127.0.0.1");
    const one = await client.rpc("scheduler.receipts", {
      receiptId: receiptRows[0]?.receiptId,
    });
    expect(one.result).toMatchObject({
      receipt: { channelId: "ops-webhook", recipient: "ops-room" },
    });

    const missed = await client.rpc("scheduler.missed", { jobId });
    expect(missed.error).toBeUndefined();
    expect((missed.result as { missed: unknown[] }).missed).toHaveLength(1);

    const blocked = await client.rpc("cron.trigger", { id: jobId });
    expect(blocked.result).toMatchObject({
      executed: true,
      delivered: false,
      blockedReason: "REGULATORY_CITATION_FAILED",
    });
    expect(mock.bodies).toHaveLength(1);

    const failed = await client.rpc("scheduler.history", {
      jobId,
      status: "failed",
    });
    expect((failed.result as { runs: unknown[] }).runs).toHaveLength(1);

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    expect(audit.verifyChain().ok).toBe(true);
    expect(audit.listAll().some((entry) => entry.code === "SCHEDULER_DELIVERY_RECEIPT")).toBe(
      true
    );
    expect(audit.listAll().some((entry) => entry.code === "REGULATORY_CITATION_FAILED")).toBe(
      true
    );
    audit.close();
  });
});
