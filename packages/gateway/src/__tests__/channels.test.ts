import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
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

function listen(
  handler: http.RequestListener
): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to bind mock channel endpoint."));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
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
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) await closeServer(server);
  }
});

async function startGateway(channels: unknown[]): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-channels-"));
  fs.writeFileSync(
    path.join(workspace, "channels.json"),
    JSON.stringify({ channels }, null, 2)
  );
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port, TOKEN);
  return client;
}

describe("gateway channels", () => {
  it("lists adapters, sends to an allowlisted recipient, and records receipts", async () => {
    const hits: string[] = [];
    const mock = await listen((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    servers.push(mock.server);
    const c = await startGateway([
      {
        id: "hook",
        adapter: "webhook",
        recipientAllowlist: ["room-1"],
        allowedCapabilities: [],
        outboundUrl: `${mock.url}/hook`,
        declaredHosts: ["127.0.0.1"],
        secretRef: "none",
      },
    ]);

    const listed = await c.rpc("channels.list");
    expect(
      (listed.result as { channels: Array<{ id: string }> }).channels.map((item) => item.id)
    ).toEqual(["hook"]);

    await c.rpc("settings.setCapability", {
      key: "channels.externalSend",
      enabled: true,
      approval: "allow",
    });

    const sent = await c.rpc("channels.send", {
      channelId: "hook",
      recipient: "room-1",
      text: "hello channel",
    });
    expect(sent.error).toBeUndefined();
    expect(sent.result).toMatchObject({
      outcome: "ok",
      code: "CHANNEL_SEND_OK",
      channelId: "hook",
      recipient: "room-1",
    });
    expect(hits).toEqual(["/hook"]);

    const receipts = await c.rpc("channels.receipts", { channelId: "hook" });
    expect(
      (receipts.result as { receipts: Array<{ code: string }> }).receipts[0]?.code
    ).toBe("CHANNEL_SEND_OK");

    const denied = await c.rpc("channels.send", {
      channelId: "hook",
      recipient: "stranger",
      text: "nope",
    });
    expect(denied.error?.message).toMatch(/CHANNEL_RECIPIENT_DENIED/);
    expect(hits).toEqual(["/hook"]);

    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("stamps inbound origin and denies a globally allowed capability the channel did not grant", async () => {
    const c = await startGateway([
      {
        id: "ops",
        adapter: "webhook",
        recipientAllowlist: ["room-1"],
        outboundUrl: "http://127.0.0.1:9/hook",
        declaredHosts: ["127.0.0.1"],
        secretRef: "none",
      },
    ]);
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });

    const inbound = await c.rpc("channels.ingestInbound", {
      channelId: "ops",
      text: "write a file",
      skipSignature: true,
      probe: {
        toolName: "fs_write",
        requiredCapability: "filesystem.writeWorkspace",
        args: { path: "owned.txt", content: "nope" },
      },
    });
    expect(inbound.error).toBeUndefined();
    expect(inbound.result).toMatchObject({
      origin: "channel:ops",
      probe: { action: "block", code: "CHANNEL_CAPABILITY_DENIED" },
    });
    expect(fs.existsSync(path.join(workspace!, "owned.txt"))).toBe(false);

    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    expect(
      audit.listAll().some((entry) => entry.code === "CHANNEL_CAPABILITY_DENIED")
    ).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });
});
