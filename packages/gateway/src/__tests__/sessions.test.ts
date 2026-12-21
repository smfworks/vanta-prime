import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmCompletionRequest, LlmProvider } from "@vanta-prime/runtime";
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

let workspace: string;
let handle: GatewayHandle;
let client: TestClient | null = null;

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-sessions-"));
});

afterEach(async () => {
  client?.close();
  client = null;
  await handle?.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function start(provider: LlmProvider): Promise<TestClient> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: "mock-model",
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port, TOKEN);
  return client;
}

describe("gateway session history and RPCs", () => {
  it("loads prior turns on a later agent.prompt and never writes secrets to JSONL", async () => {
    const seen: LlmCompletionRequest[] = [];
    const c = await start({
      id: "mock",
      async complete(req) {
        seen.push(req);
        return { content: `reply-${seen.length}`, toolCalls: [] };
      },
    });

    await c.rpc("agent.prompt", {
      sessionId: "sess-history",
      prompt: "Remember project codename ORBIT.",
    });
    await c.rpc("agent.prompt", {
      sessionId: "sess-history",
      prompt: "What codename did I give you?",
    });

    const second = seen[1]?.messages ?? [];
    expect(second.some((message) => message.content.includes("ORBIT"))).toBe(true);
    expect(second.some((message) => message.content.includes("reply-1"))).toBe(true);
    expect(
      second.filter(
        (message) =>
          message.role === "user" &&
          message.content === "What codename did I give you?"
      )
    ).toHaveLength(1);

    await c.rpc("agent.prompt", {
      sessionId: "sess-secret",
      prompt: "Store api_key=supersecretvalue123 for later.",
    });
    const jsonl = fs.readFileSync(
      path.join(workspace, "sessions", "sess-secret.jsonl"),
      "utf8"
    );
    expect(jsonl).not.toContain("supersecretvalue123");
    expect(jsonl).toContain("[REDACTED]");
  });

  it("rejects path-traversal session ids on prompt and session RPCs", async () => {
    const c = await start({
      id: "mock",
      complete: async () => ({ content: "ok", toolCalls: [] }),
    });

    const prompt = await c.rpc("agent.prompt", {
      sessionId: "../escape",
      prompt: "hello",
    });
    expect(prompt.error?.code).toBe(-32602);
    expect(prompt.error?.message).toMatch(/Invalid sessionId/);

    const get = await c.rpc("sessions.get", { sessionId: "foo/../../etc" });
    expect(get.error?.code).toBe(-32602);

    const cancel = await c.rpc("agent.cancel", { sessionId: "..\\windows" });
    expect(cancel.error?.code).toBe(-32602);
  });

  it("lists, reads, and searches session transcripts", async () => {
    const c = await start({
      id: "mock",
      complete: async () => ({ content: "Retention is seven years.", toolCalls: [] }),
    });

    await c.rpc("agent.prompt", {
      sessionId: "sess-alpha",
      prompt: "Document the retention schedule.",
    });
    await c.rpc("agent.prompt", {
      sessionId: "sess-beta",
      prompt: "Unrelated weather question.",
    });

    const listed = await c.rpc("sessions.list");
    const sessions = (
      listed.result as {
        sessions: Array<{
          sessionId: string;
          title: string;
          turnCount: number;
          updatedAt: string;
          lastPreview: string;
        }>;
      }
    ).sessions;
    expect(sessions.map((session) => session.sessionId)).toEqual(
      expect.arrayContaining(["sess-alpha", "sess-beta"])
    );
    const alpha = sessions.find((session) => session.sessionId === "sess-alpha");
    expect(alpha?.title).toContain("retention schedule");
    expect(alpha?.turnCount).toBe(2);
    expect(alpha?.lastPreview).toContain("seven years");
    expect(alpha?.updatedAt).toBeTruthy();

    const page = await c.rpc("sessions.get", {
      sessionId: "sess-alpha",
      limit: 1,
      offset: 0,
    });
    const transcript = page.result as {
      sessionId: string;
      entries: Array<{ role: string; content: string; timestamp: string }>;
      total: number;
    };
    expect(transcript.sessionId).toBe("sess-alpha");
    expect(transcript.total).toBe(2);
    expect(transcript.entries).toHaveLength(1);
    expect(transcript.entries[0]?.role).toBe("user");
    expect(transcript.entries[0]?.content).toContain("retention schedule");

    const search = await c.rpc("sessions.search", { query: "retention schedule" });
    const hits = (
      search.result as {
        hits: Array<{ sessionId: string; snippet: string; timestamp: string }>;
      }
    ).hits;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.sessionId).toBe("sess-alpha");
    expect(hits[0]?.timestamp).toBeTruthy();
    expect(hits[0]?.snippet.toLowerCase()).toContain("retention");
  });
});
