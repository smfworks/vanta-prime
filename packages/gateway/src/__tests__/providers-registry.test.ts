import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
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

describe("gateway provider registry", () => {
  it("lists roles, checks health, and routes image chat to a vision provider", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-registry-"));
    const seen: string[] = [];
    const vision = await listen((req, res) => {
      seen.push(req.url ?? "");
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (req.url?.endsWith("/models")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "vision-model" }] }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: `vision:${body.includes("image_url")}` } }],
          })
        );
      });
    });
    servers.push(vision.server);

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
              id: "vision-local",
              label: "Vision",
              kind: "local-http",
              baseUrl: vision.url,
              model: "vision-model",
              roles: ["vision"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
            },
          ],
          fallbackChains: {
            chat: ["chat-local"],
            vision: ["vision-local"],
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

    const roles = await client.rpc("providers.roles");
    expect(roles.error).toBeUndefined();
    const roleResult = roles.result as {
      roles: { vision: { chain: string[] } };
    };
    expect(roleResult.roles.vision.chain).toEqual(["vision-local"]);

    const health = await client.rpc("providers.health", {
      providerId: "vision-local",
    });
    expect(health.error).toBeUndefined();
    expect(
      (health.result as { results: Array<{ ok: boolean }> }).results[0]?.ok
    ).toBe(true);

    const pngPath = path.join(workspace, "pixel.png");
    fs.writeFileSync(pngPath, PNG_1X1);
    const chat = await client.rpc("chat.send", {
      prompt: "describe",
      sessionId: "vision-sess",
      images: [{ path: "pixel.png" }],
    });
    expect(chat.error).toBeUndefined();
    expect(JSON.stringify(chat.result)).toContain("vision:true");

    const transcript = await client.rpc("sessions.get", {
      sessionId: "vision-sess",
    });
    const dumped = JSON.stringify(transcript);
    expect(dumped).toContain("sha256=");
    expect(dumped).not.toContain(PNG_1X1.toString("base64"));

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const events = audit.tail(50);
    const auditDump = JSON.stringify(events);
    expect(auditDump).toContain("PROVIDER_IMAGE_ACCEPTED");
    expect(auditDump).not.toContain(PNG_1X1.toString("base64"));
    expect(audit.verifyChain().ok).toBe(true);
    audit.close?.();
  });

  it("rejects image chat when no vision provider is configured", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-registry-"));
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
          ],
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
    const chat = await client.rpc("chat.send", {
      prompt: "describe",
      images: [
        {
          dataUri: `data:image/png;base64,${PNG_1X1.toString("base64")}`,
        },
      ],
    });
    expect(chat.error?.message).toMatch(/vision/i);
  });
});
