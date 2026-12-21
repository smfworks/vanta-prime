import fs from "node:fs";
import http from "node:http";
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

function openaiHandler(label: string): http.RequestListener {
  return (req, res) => {
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "local-model" }] }));
      return;
    }
    if (req.url?.endsWith("/chat/completions")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: label, tool_calls: [] } }],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  };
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

describe("gateway providers", () => {
  it("lists providers with secretStatus and never returns secret values", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-providers-"));
    const secret = "super-secret-provider-key";
    process.env.VP_TEST_PROVIDER_KEY = secret;
    try {
      fs.writeFileSync(
        path.join(workspace, "settings.json"),
        JSON.stringify({
          workspaceRoot: workspace,
          providers: {
            activeId: "local-default",
            entries: [
              {
                id: "local-default",
                label: "Local OpenAI-compatible",
                kind: "openai-compatible",
                baseUrl: "http://127.0.0.1:9/v1",
                model: "local-model",
                apiKeyRef: "env:VP_TEST_PROVIDER_KEY",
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
      const listed = await client.rpc("providers.list");
      expect(listed.error).toBeUndefined();
      const result = listed.result as {
        activeId: string;
        entries: Array<{ secretStatus: string; apiKeyRef?: string }>;
      };
      expect(result.activeId).toBe("local-default");
      expect(result.entries[0]?.secretStatus).toBe("resolved");
      expect(result.entries[0]?.apiKeyRef).toBe("env:VP_TEST_PROVIDER_KEY");
      expect(JSON.stringify(listed)).not.toContain(secret);
    } finally {
      delete process.env.VP_TEST_PROVIDER_KEY;
    }
  });

  it("rejects plaintext apiKeyRef on settings.update and keeps secrets out of audit logs", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-providers-"));
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port, TOKEN);
    const rejected = await client.rpc("settings.update", {
      providers: {
        activeId: "hosted",
        entries: [
          {
            id: "hosted",
            label: "Hosted",
            kind: "openai-compatible",
            baseUrl: "http://127.0.0.1:8080/v1",
            model: "local-model",
            apiKeyRef: "sk-1234plaintextsecretvalue",
          },
        ],
      },
    });
    expect(rejected.error?.message).toContain("SECRET_REF_REQUIRED");
    const settingsPath = path.join(workspace, "settings.json");
    if (fs.existsSync(settingsPath)) {
      expect(fs.readFileSync(settingsPath, "utf8")).not.toContain(
        "sk-1234plaintextsecretvalue"
      );
    }
    const current = await client.rpc("settings.get");
    expect(JSON.stringify(current)).not.toContain("sk-1234plaintextsecretvalue");

    const audit = await client.rpc("audit.tail", { limit: 20 });
    expect(JSON.stringify(audit)).not.toContain("sk-1234plaintextsecretvalue");
  });

  it("redacts a resolved provider secret from tool output", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-providers-"));
    const secret = "resolved-provider-secret-value";
    process.env.VP_TEST_PROVIDER_KEY = secret;
    const toolMessages: string[] = [];
    let call = 0;
    try {
      fs.writeFileSync(path.join(workspace, "notes.txt"), `token=${secret}\n`);
      fs.writeFileSync(
        path.join(workspace, "settings.json"),
        JSON.stringify({
          workspaceRoot: workspace,
          providers: {
            activeId: "local-default",
            entries: [
              {
                id: "local-default",
                label: "Local OpenAI-compatible",
                kind: "mock",
                baseUrl: "",
                model: "mock-model",
                apiKeyRef: "env:VP_TEST_PROVIDER_KEY",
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
        provider: {
          id: "mock",
          async complete(req) {
            if (call++ === 0) {
              return {
                content: "",
                toolCalls: [
                  { id: "tc-secret", name: "fs_read", arguments: { path: "notes.txt" } },
                ],
              };
            }
            const last = req.messages[req.messages.length - 1];
            if (last.role === "tool") toolMessages.push(last.content);
            return { content: "read complete", toolCalls: [] };
          },
        },
      });
      client = await TestClient.connect(handle.port, TOKEN);
      await client.rpc("settings.setCapability", {
        key: "filesystem.readWorkspace",
        enabled: true,
        approval: "allow",
      });
      const prompt = await client.rpc("agent.prompt", {
        sessionId: "secret-redact",
        prompt: "read notes",
      });
      expect(prompt.error).toBeUndefined();
      expect(toolMessages.join("\n")).not.toContain(secret);
      expect(toolMessages.join("\n")).toContain("[REDACTED]");
      expect(JSON.stringify(prompt)).not.toContain(secret);
    } finally {
      delete process.env.VP_TEST_PROVIDER_KEY;
    }
  });

  it("hot-reloads the active provider after settings.update without restart", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-providers-"));
    const first = await listen(openaiHandler("from-provider-a"));
    const second = await listen(openaiHandler("from-provider-b"));
    servers.push(first.server, second.server);

    fs.writeFileSync(
      path.join(workspace, "settings.json"),
      JSON.stringify({
        workspaceRoot: workspace,
        providers: {
          activeId: "provider-a",
          entries: [
            {
              id: "provider-a",
              label: "Provider A",
              kind: "openai-compatible",
              baseUrl: first.url,
              model: "model-a",
            },
            {
              id: "provider-b",
              label: "Provider B",
              kind: "openai-compatible",
              baseUrl: second.url,
              model: "model-b",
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

    const firstTurn = await client.rpc("agent.prompt", {
      sessionId: "reload-1",
      prompt: "hello",
    });
    expect(firstTurn.error).toBeUndefined();
    expect(JSON.stringify(firstTurn.result)).toContain("from-provider-a");

    const updated = await client.rpc("settings.update", {
      providers: { activeId: "provider-b" },
    });
    expect(updated.error).toBeUndefined();

    const audit = await client.rpc("audit.tail", { limit: 20 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "SETTINGS_UPDATED")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("sk-");

    const secondTurn = await client.rpc("agent.prompt", {
      sessionId: "reload-2",
      prompt: "hello",
    });
    expect(secondTurn.error).toBeUndefined();
    expect(JSON.stringify(secondTurn.result)).toContain("from-provider-b");
  });

  it("tests provider reachability through providers.test with an injectable fetch", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-providers-"));
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
      llmFetch: async (url) => {
        if (url.endsWith("/models")) {
          return { ok: true, status: 200, json: async () => ({ data: [] }) };
        }
        return { ok: false, status: 500, text: async () => "nope" };
      },
    });
    client = await TestClient.connect(handle.port, TOKEN);
    const tested = await client.rpc("providers.test", {
      baseUrl: "http://127.0.0.1:8080/v1",
      model: "local-model",
      kind: "openai-compatible",
    });
    expect(tested.error).toBeUndefined();
    expect(tested.result).toMatchObject({ ok: true, model: "local-model" });
    expect((tested.result as { latencyMs: number }).latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("lists named posture presets for the operator console", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-providers-"));
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port, TOKEN);
    const listed = await client.rpc("policy.posturePresets");
    expect(listed.error).toBeUndefined();
    const presets = (
      listed.result as {
        presets: Array<{
          id: string;
          capabilities: Record<string, { enabled: boolean; approval: string }>;
        }>;
      }
    ).presets;
    expect(presets.map((preset) => preset.id)).toEqual([
      "locked-down",
      "observer",
      "workspace-assistant",
      "regulatory-analyst",
    ]);
    for (const preset of presets) {
      for (const state of Object.values(preset.capabilities)) {
        if (state.enabled) expect(state.approval).toBe("ask");
      }
      expect(preset.capabilities["shell.localExec"]?.enabled).toBe(false);
    }
  });
});
