import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
  method?: string;
  params?: Record<string, unknown>;
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();
  public events: RpcResponse[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      } else if (typeof msg.method === "string") {
        this.events.push(msg);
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

let workspace: string;
let handle: GatewayHandle;
let clients: TestClient[] = [];

async function start(provider?: LlmProvider): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: provider ? "mock-model" : undefined,
  });
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-post-check-"));
  clients = [];
  await start();
});

afterEach(async () => {
  for (const client of clients) client.close();
  await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(handle.port, TOKEN);
  clients.push(client);
  return client;
}

function writeProvider(
  calls: Array<{ path: string; content: string }>,
  toolMessages: string[]
): LlmProvider {
  let round = 0;
  return {
    id: "mock",
    async complete(req) {
      if (round++ === 0) {
        return {
          content: "",
          toolCalls: calls.map((call, index) => ({
            id: `w${index + 1}`,
            name: "fs_write",
            arguments: call,
          })),
        };
      }
      for (const message of req.messages) {
        if (message.role === "tool" && !toolMessages.includes(message.content)) {
          toolMessages.push(message.content);
        }
      }
      return { content: "write complete", toolCalls: [] };
    },
  };
}

async function auditEvents(
  client: TestClient
): Promise<Array<{ code?: string; reason?: string; toolName?: string }>> {
  const audit = await client.rpc("audit.tail", { limit: 80 });
  return (audit.result as { events: Array<{ code?: string; reason?: string; toolName?: string }> })
    .events;
}

describe("gateway artifact post-checks", () => {
  it("re-reads a valid JSON and markdown write, audits POST_CHECK_PASS, and records artifactSha256", async () => {
    const toolMessages: string[] = [];
    await handle.close();
    await start(
      writeProvider(
        [
          { path: "notes.md", content: "hello workspace\n" },
          { path: "data.json", content: '{"ok":true}\n' },
        ],
        toolMessages
      )
    );
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });

    const prompt = await client.rpc("agent.prompt", {
      sessionId: "post-pass",
      prompt: "write files",
    });
    expect((prompt.result as { output: string }).output).toBe("write complete");
    expect(toolMessages.some((message) => message.includes("POST_CHECK_PASS"))).toBe(true);
    expect(toolMessages.some((message) => message.includes("artifactSha256"))).toBe(true);

    const events = await auditEvents(client);
    const passes = events.filter((event) => event.code === "POST_CHECK_PASS");
    expect(passes.length).toBeGreaterThanOrEqual(2);
    expect(passes.every((event) => (event.reason ?? "").includes("artifactSha256="))).toBe(
      true
    );

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("audits POST_CHECK_FAIL with a failureClass tag for malformed JSON and invalid SKILL.md", async () => {
    const toolMessages: string[] = [];
    let round = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (round++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "bad-json",
                name: "fs_write",
                arguments: { path: "broken.json", content: "{not json" },
              },
              {
                id: "bad-skill",
                name: "fs_write",
                arguments: {
                  path: "skills/bad-skill/SKILL.md",
                  content: "no frontmatter\n",
                },
              },
            ],
          };
        }
        for (const message of req.messages) {
          if (message.role === "tool" && !toolMessages.includes(message.content)) {
            toolMessages.push(message.content);
          }
        }
        return { content: "wrote invalid artifacts", toolCalls: [] };
      },
    };
    await handle.close();
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });

    await client.rpc("agent.prompt", {
      sessionId: "post-fail",
      prompt: "write invalid files",
    });

    const events = await auditEvents(client);
    const fails = events.filter((event) => event.code === "POST_CHECK_FAIL");
    expect(fails.length).toBeGreaterThanOrEqual(2);
    expect(fails.some((event) => (event.reason ?? "").includes("failureClass=bad_input"))).toBe(
      true
    );
    expect(toolMessages.some((message) => message.includes("POST_CHECK_FAIL"))).toBe(true);

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("audits permission_denied with zero retries and zero capability widening", async () => {
    let toolRounds = 0;
    const toolMessages: string[] = [];
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        const last = req.messages[req.messages.length - 1];
        if (last?.role === "tool") {
          toolRounds += 1;
          toolMessages.push(last.content);
          return { content: "blocked", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "blocked-write",
              name: "fs_write",
              arguments: { path: "denied.txt", content: "should not write\n" },
            },
          ],
        };
      },
    };
    await handle.close();
    await start(provider);
    const client = await connect();

    const prompt = await client.rpc("agent.prompt", {
      sessionId: "post-deny",
      prompt: "write denied",
    });
    const body = prompt.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string; failureClass?: string }>;
    };
    expect(body.blockedTools[0]).toMatchObject({
      toolName: "fs_write",
      code: "CAPABILITY_DISABLED",
    });
    expect(toolRounds).toBe(1);
    expect(fs.existsSync(path.join(workspace, "denied.txt"))).toBe(false);
    expect(toolMessages[0]).toContain("permission_denied");
    expect(toolMessages[0]).toContain('"retryable":false');
    expect(toolMessages[0]).toContain('"maxFallbacks":0');
    expect(toolMessages[0]).not.toContain("validate_and_retry_once");

    const events = await auditEvents(client);
    expect(
      events.some(
        (event) =>
          (event.reason ?? "").includes("failureClass=permission_denied") &&
          (event.reason ?? "").includes("retryable=false") &&
          (event.reason ?? "").includes("maxFallbacks=0")
      )
    ).toBe(true);
    expect(events.some((event) => event.code === "VERIFY_FAIL")).toBe(false);

    const classified = await client.rpc("verify.classifyFailure", {
      code: "CAPABILITY_DISABLED",
      reason: "Capability is OFF",
    });
    expect(classified.result).toMatchObject({
      failureClass: "permission_denied",
      fallback: {
        retryable: false,
        maxFallbacks: 0,
        mayWidenCapability: false,
        action: "stop_and_surface",
      },
    });

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });
});
