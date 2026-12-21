import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "phase6-exit-gateway-token-012345";
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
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

function listen(
  handler: http.RequestListener
): Promise<{ server: http.Server; url: string; port: number }> {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to bind local test server."));
        return;
      }
      resolve({
        server,
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
      });
    });
    server.on("error", reject);
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

let workspace: string | undefined;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;
const servers: http.Server[] = [];

afterEach(async () => {
  client?.close();
  client = undefined;
  if (handle) {
    await handle.close();
    handle = undefined;
  }
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) await closeServer(server);
  }
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
});

async function enable(
  c: TestClient,
  key: string,
  approval: "allow" | "ask" = "allow"
): Promise<void> {
  const result = await c.rpc("settings.setCapability", { key, enabled: true, approval });
  expect(result.error).toBeUndefined();
}

describe("Phase 6 exit criteria", () => {
  it("delivers a citation-verified regulatory report to an allowlisted webhook and fails closed when uncited", async () => {
    const bodies: string[] = [];
    const hook = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        bodies.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    servers.push(hook.server);

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase6-exit-sched-"));
    fs.writeFileSync(
      path.join(workspace, "channels.json"),
      JSON.stringify({
        channels: [
          {
            id: "ops-webhook",
            adapter: "webhook",
            recipientAllowlist: ["ops-room"],
            allowedCapabilities: [],
            outboundUrl: `${hook.url}/hooks/report`,
            declaredHosts: ["127.0.0.1"],
            secretRef: "none",
          },
        ],
      })
    );
    const drafts = [CITED, "Records are kept forever."];
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider: {
        id: "phase6-exit-provider",
        complete: async () => ({
          content: drafts.shift() ?? "Records are kept forever.",
          toolCalls: [],
        }),
      },
      model: "mock-model",
      approvalTimeoutMs: 4000,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);
    await enable(client, "filesystem.writeWorkspace");
    await enable(client, "scheduler.cronWrite");
    await enable(client, "channels.externalSend");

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
      missedRunPolicy: "catch_up",
      deliverTo: { channelId: "ops-webhook", recipient: "ops-room" },
    });
    expect(created.error).toBeUndefined();
    const job = (created.result as { job: { id: string; missedRunPolicy: string } }).job;
    expect(job.missedRunPolicy).toBe("catch_up");

    const delivered = await client.rpc("cron.trigger", { id: job.id });
    expect(delivered.error).toBeUndefined();
    expect(delivered.result).toMatchObject({ executed: true, delivered: true });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("[SRC-001]");
    expect(bodies[0]).toContain("ops-room");

    const history = await client.rpc("scheduler.history", {
      jobId: job.id,
      status: "succeeded",
    });
    const runs = (
      history.result as {
        runs: Array<{
          citationCount: number;
          auditEntryHash?: string;
          deliveryReceiptId?: string;
          regulatoryMode: boolean;
        }>;
      }
    ).runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]?.regulatoryMode).toBe(true);
    expect(runs[0]?.citationCount).toBeGreaterThan(0);
    expect(runs[0]?.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(runs[0]?.deliveryReceiptId).toMatch(/^rcpt_/);

    const receipts = await client.rpc("scheduler.receipts", { jobId: job.id });
    const receiptRows = (
      receipts.result as {
        receipts: Array<{
          receiptId: string;
          host: string;
          recipient: string;
          auditEntryHash?: string;
          outputSha256: string;
        }>;
      }
    ).receipts;
    expect(receiptRows).toHaveLength(1);
    expect(receiptRows[0]).toMatchObject({
      host: "127.0.0.1",
      recipient: "ops-room",
    });
    expect(receiptRows[0]?.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);

    const blocked = await client.rpc("cron.trigger", { id: job.id });
    expect(blocked.result).toMatchObject({
      executed: true,
      delivered: false,
      blockedReason: "REGULATORY_CITATION_FAILED",
    });
    expect(bodies).toHaveLength(1);

    const failed = await client.rpc("scheduler.history", { jobId: job.id, status: "failed" });
    expect((failed.result as { runs: Array<{ error?: string }> }).runs[0]?.error).toBe(
      "REGULATORY_CITATION_FAILED"
    );

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const events = audit.listAll();
    const receiptEvent = events.find((entry) => entry.code === "SCHEDULER_DELIVERY_RECEIPT");
    expect(receiptEvent?.entryHash).toBe(receiptRows[0]?.auditEntryHash);
    expect(receiptEvent?.evidenceSha256).toBe(receiptRows[0]?.outputSha256);
    expect(events.some((entry) => entry.code === "REGULATORY_CITATION_FAILED")).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("stores a content-addressed media artifact whose provenance is bound into the audit log", async () => {
    const media = await listen((req, res) => {
      if (req.method === "POST" && req.url?.includes("/images/generations")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1.toString("base64") }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(media.server);
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase6-exit-media-"));
    fs.writeFileSync(
      path.join(workspace, "settings.json"),
      JSON.stringify({
        workspaceRoot: workspace,
        providers: {
          activeId: "chat-local",
          entries: [
            {
              id: "chat-local",
              label: "Chat",
              kind: "mock",
              baseUrl: "",
              model: "mock-model",
              roles: ["chat"],
              secretRef: "none",
            },
            {
              id: "media-local",
              label: "Media",
              kind: "local-http",
              baseUrl: `${media.url}/v1`,
              model: "image-model",
              roles: ["media"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
            },
          ],
          fallbackChains: {
            chat: ["chat-local"],
            media: ["media-local"],
          },
        },
      })
    );
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);
    await enable(client, "media.generate");

    const generated = await client.rpc("media.generate", {
      prompt: "a one pixel square",
      kind: "image",
    });
    expect(generated.error).toBeUndefined();
    const created = generated.result as {
      artifactId: string;
      artifactSha256: string;
      sidecarSha256: string;
    };
    expect(created.artifactId).toMatch(/^art_/);
    expect(created.artifactSha256).toMatch(/^[a-f0-9]{64}$/);

    const listed = await client.rpc("artifacts.list");
    expect(
      (listed.result as { artifacts: Array<{ artifactSha256: string }> }).artifacts
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          artifactId: created.artifactId,
          artifactSha256: created.artifactSha256,
          mimeType: "image/png",
        }),
      ])
    );

    const fetched = await client.rpc("artifacts.get", { artifactId: created.artifactId });
    const detail = fetched.result as {
      artifactSha256: string;
      sidecarSha256: string;
      provenance: {
        promptSha256: string;
        providerId: string;
        auditEntryHash: string;
        auditSeq: number;
      };
    };
    expect(detail.artifactSha256).toBe(created.artifactSha256);
    expect(detail.sidecarSha256).toBe(created.sidecarSha256);
    expect(detail.provenance.providerId).toBe("media-local");
    expect(detail.provenance.auditEntryHash).toMatch(/^[a-f0-9]{64}$/);

    const verified = await client.rpc("artifacts.verify", { artifactId: created.artifactId });
    expect(verified.result).toMatchObject({
      ok: true,
      artifactId: created.artifactId,
      artifactSha256: created.artifactSha256,
    });

    const bytes = fs.readFileSync(
      path.join(workspace, ".vanta", "artifacts", `${created.artifactId}.png`)
    );
    expect(crypto.createHash("sha256").update(bytes).digest("hex")).toBe(created.artifactSha256);
    const sidecar = JSON.parse(
      fs.readFileSync(
        path.join(workspace, ".vanta", "artifacts", `${created.artifactId}.provenance.json`),
        "utf8"
      )
    ) as { artifactSha256: string; auditEntryHash: string };
    expect(sidecar.artifactSha256).toBe(created.artifactSha256);
    expect(sidecar.auditEntryHash).toBe(detail.provenance.auditEntryHash);

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const createdEvent = audit.listAll().find((entry) => entry.code === "ARTIFACT_CREATED");
    expect(createdEvent?.entryHash).toBe(detail.provenance.auditEntryHash);
    expect(createdEvent?.reason).toContain(created.artifactSha256);
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("denies an inbound channel origin that lacks an explicit grant and allows the intersection", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase6-exit-channel-"));
    fs.writeFileSync(path.join(workspace, "notes.txt"), "readable\n");
    fs.writeFileSync(
      path.join(workspace, "channels.json"),
      JSON.stringify({
        channels: [
          {
            id: "ops",
            adapter: "webhook",
            recipientAllowlist: ["ops-room"],
            allowedCapabilities: ["filesystem.readWorkspace"],
            outboundUrl: "http://127.0.0.1:9/hook",
            declaredHosts: ["127.0.0.1"],
            secretRef: "none",
          },
        ],
      })
    );
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);
    await enable(client, "filesystem.writeWorkspace");
    await enable(client, "filesystem.readWorkspace");

    const denied = await client.rpc("channels.ingestInbound", {
      channelId: "ops",
      text: "write a file",
      skipSignature: true,
      probe: {
        toolName: "fs_write",
        requiredCapability: "filesystem.writeWorkspace",
        args: { path: "owned.txt", content: "nope" },
      },
    });
    expect(denied.error).toBeUndefined();
    expect(denied.result).toMatchObject({
      origin: "channel:ops",
      probe: { action: "block", code: "CHANNEL_CAPABILITY_DENIED" },
    });
    expect(fs.existsSync(path.join(workspace, "owned.txt"))).toBe(false);

    const allowed = await client.rpc("channels.ingestInbound", {
      channelId: "ops",
      text: "read notes",
      skipSignature: true,
      probe: {
        toolName: "fs_read",
        requiredCapability: "filesystem.readWorkspace",
        args: { path: "notes.txt" },
      },
    });
    expect(allowed.error).toBeUndefined();
    expect(allowed.result).toMatchObject({
      origin: "channel:ops",
      probe: { action: "allow" },
    });

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    expect(audit.listAll().some((entry) => entry.code === "CHANNEL_CAPABILITY_DENIED")).toBe(
      true
    );
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("falls back across an ordered provider chain and scrubs image bytes from the audit log", async () => {
    const hits: string[] = [];
    const primary = await listen((req, res) => {
      hits.push(`primary:${req.url ?? ""}`);
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("unavailable");
    });
    const secondary = await listen((req, res) => {
      hits.push(`secondary:${req.url ?? ""}`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "fallback-ok" } }],
        })
      );
    });
    servers.push(primary.server, secondary.server);

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase6-exit-fallback-"));
    fs.writeFileSync(
      path.join(workspace, "settings.json"),
      JSON.stringify({
        workspaceRoot: workspace,
        providers: {
          activeId: "primary-chat",
          entries: [
            {
              id: "primary-chat",
              label: "Primary",
              kind: "local-http",
              baseUrl: `${primary.url}/v1`,
              model: "chat-a",
              roles: ["chat", "vision"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
              timeoutMs: 4000,
            },
            {
              id: "secondary-chat",
              label: "Secondary",
              kind: "local-http",
              baseUrl: `${secondary.url}/v1`,
              model: "chat-b",
              roles: ["chat", "vision"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
              timeoutMs: 4000,
            },
          ],
          fallbackChains: {
            chat: ["primary-chat", "secondary-chat"],
            vision: ["primary-chat", "secondary-chat"],
          },
        },
      })
    );
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);

    const chat = await client.rpc("chat.send", {
      prompt: "hello",
      sessionId: "fallback-sess",
    });
    expect(chat.error).toBeUndefined();
    expect(JSON.stringify(chat.result)).toContain("fallback-ok");
    expect(hits.some((hit) => hit.startsWith("primary:"))).toBe(true);
    expect(hits.some((hit) => hit.startsWith("secondary:"))).toBe(true);

    const image = await client.rpc("chat.send", {
      prompt: "describe",
      sessionId: "vision-sess",
      images: [{ dataUri: `data:image/png;base64,${PNG_1X1.toString("base64")}` }],
    });
    expect(image.error).toBeUndefined();
    expect(JSON.stringify(image.result)).toContain("fallback-ok");

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const events = audit.listAll();
    const dumped = JSON.stringify(events);
    expect(dumped).toContain("PROVIDER_FALLBACK");
    const imageEvent = events.find((entry) => entry.code === "PROVIDER_IMAGE_ACCEPTED");
    expect(imageEvent?.reason).toMatch(/imageSha256=[a-f0-9]{64}/);
    expect(imageEvent?.evidenceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(dumped).not.toContain(PNG_1X1.toString("base64"));
    expect(dumped).not.toContain("data:image/png;base64");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });
});
