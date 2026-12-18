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
  public closed: Promise<{ code: number; reason: string }>;

  private constructor(private readonly ws: WebSocket) {
    this.closed = new Promise((resolve) => {
      ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    });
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

  static connect(port: number, token?: string): Promise<TestClient> {
    const url = `ws://127.0.0.1:${port}/${token ? `?token=${token}` : ""}`;
    const ws = new WebSocket(url);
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

async function start(extra: { provider?: LlmProvider; model?: string } = {}): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    ...extra,
  });
}

async function restart(extra: { provider?: LlmProvider; model?: string } = {}): Promise<void> {
  await handle.close();
  await start(extra);
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gateway-"));
  clients = [];
  await start();
});

afterEach(async () => {
  for (const c of clients) c.close();
  await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function connect(token = TOKEN): Promise<TestClient> {
  const c = await TestClient.connect(handle.port, token);
  clients.push(c);
  return c;
}

describe("gateway authentication", () => {
  it("closes connections with a bad token using code 4001", async () => {
    const c = await TestClient.connect(handle.port, "wrong-token-0000000000");
    const { code } = await c.closed;
    expect(code).toBe(4001);
  });

  it("rejects a missing token", async () => {
    const c = await TestClient.connect(handle.port);
    const { code } = await c.closed;
    expect(code).toBe(4001);
  });

  it("accepts a valid token and emits a ready event with default-off posture", async () => {
    const c = await connect();
    await new Promise((r) => setTimeout(r, 30));
    expect(c.events.some((e) => e.params?.event === "ready")).toBe(true);
    expect(c.events.find((e) => e.params?.event === "ready")?.params?.posture).toBe(
      "default-off"
    );
  });
});

describe("gateway RPC surface", () => {
  it("serves default-OFF settings and system status", async () => {
    const c = await connect();
    const status = await c.rpc("system.status");
    expect((status.result as Record<string, unknown>).posture).toBe("default-off");

    const settings = await c.rpc("settings.get");
    const result = settings.result as {
      capabilities: Record<string, { enabled: boolean }>;
    };
    expect(Object.keys(result.capabilities)).toHaveLength(12);
    expect(
      Object.values(result.capabilities).every((cap) => !cap.enabled)
    ).toBe(true);
  });

  it("blocks privileged tools through policy.testToolCall while OFF", async () => {
    const c = await connect();
    const res = await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args: { command: "ls" },
    });
    const verdict = res.result as {
      action: string;
      blockedBy?: { code: string };
    };
    expect(verdict.action).toBe("block");
    expect(verdict.blockedBy?.code).toBe("CAPABILITY_DISABLED");
  });

  it("toggles a capability, persists it, and enforces approval mode", async () => {
    const c = await connect();
    const enable = await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });
    expect(
      (enable.result as { effectiveMode: string }).effectiveMode
    ).toBe("allow");

    // persisted to disk
    const saved = JSON.parse(
      fs.readFileSync(path.join(workspace, "settings.json"), "utf8")
    ) as { capabilities: Record<string, { enabled: boolean; approval: string }> };
    expect(saved.capabilities["shell.localExec"]).toEqual({
      enabled: true,
      approval: "allow",
    });

    const allowed = await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args: { command: "ls" },
    });
    expect((allowed.result as { action: string }).action).toBe("allow");

    const destructive = await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args: { command: "rm -rf /" },
    });
    const verdict = destructive.result as {
      action: string;
      blockedBy?: { code: string };
    };
    expect(verdict.action).toBe("block");
    expect(verdict.blockedBy?.code).toBe("DESTRUCTIVE_COMMAND_BLOCKED");

    await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      approval: "ask",
    });
    const ask = await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args: { command: "ls" },
    });
    expect((ask.result as { action: string }).action).toBe("require_approval");
  });

  it("rejects unknown capability keys", async () => {
    const c = await connect();
    const res = await c.rpc("settings.setCapability", {
      key: "not.real",
      enabled: true,
    });
    expect(res.error?.code).toBe(-32602);
  });

  it("returns -32601 for unknown methods and -32700 for bad JSON", async () => {
    const c = await connect();
    const missing = await c.rpc("nope.method");
    expect(missing.error?.code).toBe(-32601);

    const bad = await new Promise<RpcResponse>((resolve) => {
      // send malformed JSON on a raw socket
      const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/?token=${TOKEN}`);
      ws.on("open", () => ws.send("{not json"));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as RpcResponse;
        if (msg.method) return; // skip ready/event notifications
        resolve(msg);
        ws.close();
      });
    });
    expect(bad.error?.code).toBe(-32700);
  });

  it("exposes a verifiable audit trail", async () => {
    const c = await connect();
    await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
    });
    const tail = await c.rpc("audit.tail", { limit: 10 });
    const events = (tail.result as { events: Array<{ outcome: string; code?: string }> })
      .events;
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].outcome).toBe("block");
    expect(events[0].code).toBe("CAPABILITY_DISABLED");

    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("verifies Regulatory Mode drafts through the gateway", async () => {
    const c = await connect();
    const res = await c.rpc("regulatory.verify", {
      draft: "Claims without sources.",
    });
    expect((res.result as { formattedOutput: string }).formattedOutput).toContain(
      "REGULATORY_HOLD"
    );
  });
});

describe("gateway runtime, sources and scheduler RPCs", () => {
  const mockProvider = (content: string): LlmProvider => ({
    id: "mock",
    complete: async () => ({ content, toolCalls: [] }),
  });

  it("answers agent.prompt through the runtime and indexes the transcript", async () => {
    await restart({ provider: mockProvider("Hello from mock."), model: "mock-model" });
    const c = await connect();
    const res = await c.rpc("agent.prompt", {
      sessionId: "web-1",
      prompt: "say hello",
    });
    expect((res.result as { output: string }).output).toBe("Hello from mock.");

    const search = await c.rpc("memory.search", { query: "hello mock" });
    const hits = (search.result as { hits: Array<{ sessionId: string }> }).hits;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].sessionId).toBe("web-1");
  });

  it("ingests, lists, verifies against and removes validated sources", async () => {
    const c = await connect();
    const ingest = await c.rpc("sources.ingest", {
      title: "Privilege Policy",
      text: "Least privilege is mandatory for privileged accounts.",
      approvedBy: "ciso",
    });
    const result = ingest.result as {
      source: { id: string; sha256: string };
      chunkCount: number;
    };
    expect(result.source.id).toBe("SRC-101");
    expect(result.source.sha256).toHaveLength(64);
    expect(result.chunkCount).toBeGreaterThan(0);

    const list = await c.rpc("sources.list");
    expect((list.result as { sources: unknown[] }).sources).toHaveLength(1);

    const verify = await c.rpc("regulatory.verify", {
      draft: "Least privilege is mandatory for privileged accounts [SRC-101].",
    });
    expect((verify.result as { passed: boolean }).passed).toBe(true);

    const removed = await c.rpc("sources.remove", { id: "SRC-101" });
    expect((removed.result as { removed: boolean }).removed).toBe(true);
    expect((removed.result as { sources: unknown[] }).sources).toEqual([]);
  });

  it("creates, lists, triggers and deletes cron jobs with capability gating", async () => {
    await restart({ provider: mockProvider("Scheduled output."), model: "mock-model" });
    const c = await connect();

    const blocked = await c.rpc("cron.create", {
      name: "job",
      cronExpr: "0 2 * * *",
      prompt: "run",
      regulatoryMode: false,
      targetChannel: "web",
    });
    expect((blocked.result as { created: boolean }).created).toBe(false);

    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });

    const created = await c.rpc("cron.create", {
      name: "job",
      cronExpr: "0 2 * * *",
      prompt: "run",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const createdResult = created.result as {
      created: boolean;
      job: { id: string };
    };
    expect(createdResult.created).toBe(true);

    const list = await c.rpc("cron.list");
    expect((list.result as { jobs: unknown[] }).jobs).toHaveLength(1);

    const trig = await c.rpc("cron.trigger", { id: createdResult.job.id });
    const trigResult = trig.result as {
      executed: boolean;
      delivered: boolean;
      output: string;
    };
    expect(trigResult.executed).toBe(true);
    expect(trigResult.delivered).toBe(true);
    expect(trigResult.output).toBe("Scheduled output.");

    await new Promise((r) => setTimeout(r, 40));
    const delivery = c.events.find(
      (e) => e.method === "event" && e.params?.event === "cron.delivery"
    );
    expect(delivery?.params?.message).toBe("Scheduled output.");

    const deleted = await c.rpc("cron.delete", { id: createdResult.job.id });
    expect((deleted.result as { deleted: boolean }).deleted).toBe(true);
  });
});
