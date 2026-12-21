import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { bundledMediaPluginDir } from "@vanta-prime/media";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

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
        reject(new Error("Unable to bind test provider."));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}/v1` });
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

async function startGateway(mediaUrl: string): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-media-"));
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
            baseUrl: mediaUrl,
            model: "image-model",
            roles: ["media"],
            declaredHosts: ["127.0.0.1"],
            secretRef: "none",
          },
          {
            id: "embed-local",
            label: "Embeddings",
            kind: "local-http",
            baseUrl: mediaUrl,
            model: "embed-model",
            roles: ["embeddings"],
            declaredHosts: ["127.0.0.1"],
            secretRef: "none",
          },
        ],
        fallbackChains: {
          chat: ["chat-local"],
          media: ["media-local"],
          embeddings: ["embed-local"],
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
  client = await TestClient.connect(handle.port, TOKEN);
  return client;
}

describe("gateway media artifacts", () => {
  it("blocks media.generate when the capability is OFF", async () => {
    const media = await listen((_req, res) => {
      res.writeHead(500);
      res.end();
    });
    servers.push(media.server);
    const c = await startGateway(media.url);
    const denied = await c.rpc("media.generate", { prompt: "nope" });
    expect(denied.error?.message).toMatch(/CAPABILITY_DISABLED|media.generate is denied|OFF/);
  });

  it("generates, lists, and verifies artifacts, and fails closed after tampering", async () => {
    const media = await listen((req, res) => {
      if (req.url?.includes("/embeddings")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }));
        return;
      }
      if (req.url?.includes("/images/generations") && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1.toString("base64") }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(media.server);
    const c = await startGateway(media.url);
    await c.rpc("settings.setCapability", {
      key: "media.generate",
      enabled: true,
      approval: "allow",
    });

    const generated = await c.rpc("media.generate", {
      prompt: "a tiny png",
      kind: "image",
    });
    expect(generated.error).toBeUndefined();
    const payload = generated.result as {
      artifactId: string;
      artifactSha256: string;
      sidecarSha256: string;
    };
    expect(payload.artifactId).toMatch(/^art_/);

    const listed = await c.rpc("artifacts.list");
    expect(
      (listed.result as { artifacts: Array<{ artifactId: string }> }).artifacts.some(
        (item) => item.artifactId === payload.artifactId
      )
    ).toBe(true);

    const verified = await c.rpc("artifacts.verify", { artifactId: payload.artifactId });
    expect(verified.result).toMatchObject({ ok: true, artifactId: payload.artifactId });

    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    expect(audit.verifyChain().ok).toBe(true);
    expect(audit.listAll().some((entry) => entry.code === "ARTIFACT_CREATED")).toBe(true);
    audit.close();

    const artifactFile = fs
      .readdirSync(path.join(workspace!, ".vanta", "artifacts"))
      .find((name) => name.startsWith(payload.artifactId) && !name.endsWith(".json"));
    expect(artifactFile).toBeDefined();
    fs.appendFileSync(path.join(workspace!, ".vanta", "artifacts", artifactFile!), "x");
    const tampered = await c.rpc("artifacts.verify", { artifactId: payload.artifactId });
    expect(tampered.result).toMatchObject({ ok: false });
  });

  it("blocks media.generate under Integrity Lockdown and still allows artifacts.verify", async () => {
    const media = await listen((req, res) => {
      if (req.url?.includes("/images/generations")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ b64_json: PNG_1X1.toString("base64") }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(media.server);
    const c = await startGateway(media.url);
    await c.rpc("settings.setCapability", {
      key: "media.generate",
      enabled: true,
      approval: "allow",
    });
    const generated = await c.rpc("media.generate", { prompt: "before lock" });
    const artifactId = (generated.result as { artifactId: string }).artifactId;

    const db = new AuditLog(path.join(workspace!, "vanta.db"));
    db.close();
    const Database = (await import("better-sqlite3")).default;
    const sqlite = new Database(path.join(workspace!, "vanta.db"));
    sqlite.exec("UPDATE audit_events SET reason = 'tampered' WHERE id = 1");
    sqlite.close();

    const checked = await c.rpc("integrity.check");
    expect((checked.result as { lockdown: { active: boolean } }).lockdown.active).toBe(true);

    const blocked = await c.rpc("media.generate", { prompt: "during lock" });
    expect(blocked.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const verify = await c.rpc("artifacts.verify", { artifactId });
    expect(verify.error).toBeUndefined();
  });

  it("installs and enables the bundled media provider plugin", async () => {
    const media = await listen((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    servers.push(media.server);
    const c = await startGateway(media.url);
    await c.rpc("settings.setCapability", {
      key: "media.generate",
      enabled: true,
      approval: "allow",
    });
    const pluginDir = bundledMediaPluginDir();
    const installed = await c.rpc("plugins.install", {
      sourceDir: pluginDir,
      bundled: true,
    });
    expect(installed.error).toBeUndefined();
    const enabled = await c.rpc("plugins.enable", {
      id: "vanta.media",
      approvedPermissions: {
        capabilities: ["media.generate"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
    });
    expect(enabled.error).toBeUndefined();
    const providers = await c.rpc("plugins.providers.list");
    expect(
      (providers.result as { providers: Array<{ id: string; kind: string }> }).providers.some(
        (provider) => provider.kind === "media"
      )
    ).toBe(true);
  });

  it("supports hybrid memory.search", async () => {
    const media = await listen((req, res) => {
      if (req.url?.includes("/embeddings")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ embedding: [1, 0, 0, 0] }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(media.server);
    const c = await startGateway(media.url);
    const search = await c.rpc("memory.search", {
      query: "hello hybrid",
      mode: "hybrid",
    });
    expect(search.error).toBeUndefined();
    expect(search.result).toMatchObject({ mode: "hybrid" });
  });
});