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

const CONTRACT = {
  outcome: "Write a status note",
  verification: "note exists",
  constraints: "workspace only",
  boundaries: "no network",
  stopWhen: "note written",
};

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
    model: "persist-model",
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
  });
}

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(handle.port, TOKEN);
  clients.push(client);
  return client;
}

async function waitForRun(
  client: TestClient,
  sessionId: string,
  predicate: (run: Record<string, unknown>) => boolean,
  timeoutMs = 4000
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await client.rpc("persistent.status", { sessionId });
    const run = status.result as Record<string, unknown> | undefined;
    if (run && predicate(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for persistent run state");
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-persistent-gw-"));
  clients = [];
});

afterEach(async () => {
  for (const client of clients) client.close();
  if (handle) await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("persistent gateway driver", () => {
  it("starts, finishes, passes gates, and completes", async () => {
    let step = 0;
    const provider: LlmProvider = {
      id: "persist-finish",
      async complete() {
        if (step++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "fin-1",
                name: "persistent_finish",
                arguments: { summary: "note written" },
              },
            ],
          };
        }
        return { content: "done", toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });
    const started = await client.rpc("persistent.start", {
      sessionId: "sess-finish",
      origin: "operator_console",
      profile: "local",
      prompt: "write the note",
      contract: CONTRACT,
      gates: [{ id: "ok", command: "exit 0", timeoutMs: 2000 }],
    });
    expect(started.error).toBeUndefined();
    const run = await waitForRun(client, "sess-finish", (item) => item.state === "completed");
    expect(run.state).toBe("completed");
    const verify = await client.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("feeds a failing gate into the next prompt and hits max_gate_failures", async () => {
    const prompts: string[] = [];
    const provider: LlmProvider = {
      id: "persist-gate-fail",
      async complete(req: LlmCompletionRequest) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser) prompts.push(lastUser.content);
        return {
          content: "",
          toolCalls: [
            {
              id: `fin-${prompts.length}`,
              name: "persistent_finish",
              arguments: { summary: "try again" },
            },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("persistent.start", {
      sessionId: "sess-gate-fail",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      budget: { maxGateFailures: 2, maxRounds: 8 },
      gates: [{ id: "fail", command: "exit 7", timeoutMs: 2000 }],
    });
    const run = await waitForRun(
      client,
      "sess-gate-fail",
      (item) => item.state === "budget_exceeded"
    );
    expect(run.budgetReason).toBe("max_gate_failures");
    expect(prompts.some((prompt) => prompt.includes("Last gate fail failed"))).toBe(true);
  });

  it("blocks when shell.localExec is off and when gate approval is denied", async () => {
    const provider: LlmProvider = {
      id: "persist-gate-block",
      async complete() {
        return {
          content: "",
          toolCalls: [
            { id: "fin", name: "persistent_finish", arguments: { summary: "done" } },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-gate-off",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      gates: [{ id: "need-shell", command: "exit 0", timeoutMs: 2000 }],
    });
    const blocked = await waitForRun(
      client,
      "sess-gate-off",
      (item) => item.state === "blocked"
    );
    expect(blocked.blockReason).toBe("gate_needs_operator");

    await client.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "ask",
    });
    await client.rpc("persistent.start", {
      sessionId: "sess-gate-ask",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      gates: [{ id: "ask-shell", command: "exit 0", timeoutMs: 2000 }],
    });
    const deadline = Date.now() + 3000;
    let approvalId = "";
    while (Date.now() < deadline) {
      const pending = client.events.find(
        (event) =>
          event.params?.event === "approval.requested" &&
          (event.params.approval as { source?: string } | undefined)?.source ===
            "persistent.gate"
      );
      if (pending) {
        approvalId = String((pending.params?.approval as { id: string }).id);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(approvalId).toBeTruthy();
    await client.rpc("approval.respond", { id: approvalId, approved: false });
    const denied = await waitForRun(
      client,
      "sess-gate-ask",
      (item) => item.state === "blocked"
    );
    expect(denied.blockReason).toBe("gate_needs_operator");
  });

  it("lets a human prompt preempt the next continuation round", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    let calls = 0;
    const provider: LlmProvider = {
      id: "persist-preempt",
      async complete(req) {
        calls += 1;
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        order.push(lastUser?.content ?? "");
        if (calls === 1) await held;
        return { content: `round-${calls}`, toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-preempt",
      origin: "operator_console",
      profile: "local",
      prompt: "continuation-one",
      contract: CONTRACT,
      allowUnverifiedCompletion: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const human = client.rpc("agent.prompt", {
      sessionId: "sess-preempt",
      prompt: "human-now",
    });
    release?.();
    await human;
    await waitForRun(client, "sess-preempt", () => order.length >= 3, 4000);
    const humanIndex = order.findIndex((text) => text.includes("human-now"));
    const secondContinuation = order.findIndex(
      (text, index) => index > 0 && text.includes("Continue the persistent run")
    );
    expect(humanIndex).toBeGreaterThan(-1);
    expect(secondContinuation).toBeGreaterThan(humanIndex);
    await client.rpc("persistent.stop", { sessionId: "sess-preempt" });
  });

  it("rejects cron sessions and never offers persistent tools to cron turns", async () => {
    const seenTools: string[][] = [];
    const provider: LlmProvider = {
      id: "persist-cron",
      async complete(req) {
        seenTools.push((req.tools ?? []).map((tool) => tool.name));
        return { content: "cron-ok", toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    const rejected = await client.rpc("persistent.start", {
      sessionId: "cron_job1",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    expect(rejected.error?.message).toMatch(/cron/i);

    await client.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    const created = await client.rpc("cron.create", {
      name: "nightly",
      cronExpr: "0 0 1 1 *",
      prompt: "cron persistent tools?",
      targetChannel: "web",
    });
    const jobId = (created.result as { job: { id: string } }).job.id;
    expect(jobId).toBeTruthy();
    await client.rpc("cron.trigger", { id: jobId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seenTools.some((tools) => tools.includes("persistent_finish"))).toBe(false);
  });

  it("pauses active runs on gateway restart and waits for resume", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider: LlmProvider = {
      id: "persist-restart",
      async complete() {
        await held;
        return { content: "still working", toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-restart",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await waitForRun(client, "sess-restart", (item) => item.state === "active");
    client.close();
    await handle.close();
    release?.();
    await start(provider);
    const next = await connect();
    const paused = await waitForRun(
      next,
      "sess-restart",
      (item) => item.state === "paused"
    );
    expect(paused.pauseReason).toBe("gateway_restarted");
    const audit = await next.rpc("audit.tail", { limit: 50 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "PERSISTENT_PAUSED_RESTART")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const still = await next.rpc("persistent.status", { sessionId: "sess-restart" });
    expect((still.result as { state: string }).state).toBe("paused");
  });

  it("aborts an in-flight round when paused", async () => {
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider: LlmProvider = {
      id: "persist-pause",
      complete(req) {
        started?.();
        return new Promise((_resolve, reject) => {
          const abort = (): void => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (req.signal?.aborted) {
            abort();
            return;
          }
          req.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-pause",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await startedPromise;
    const paused = await client.rpc("persistent.pause", { sessionId: "sess-pause" });
    expect((paused.result as { state: string }).state).toBe("paused");
  });

  it("ends a long round when the wall-clock budget expires", async () => {
    const provider: LlmProvider = {
      id: "persist-wall",
      complete(req) {
        return new Promise((_resolve, reject) => {
          const abort = (): void => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (req.signal?.aborted) {
            abort();
            return;
          }
          req.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-wall",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      budget: { maxWallClockMs: 80 },
    });
    const run = await waitForRun(
      client,
      "sess-wall",
      (item) => item.state === "budget_exceeded",
      3000
    );
    expect(run.budgetReason).toBe("max_wall_clock");
  });

  it("suppresses duplicate fs_write calls and blocks a repeated suppression", async () => {
    let step = 0;
    const provider: LlmProvider = {
      id: "persist-ledger",
      async complete() {
        step += 1;
        if (step <= 3) {
          return {
            content: `write-${step}`,
            toolCalls: [
              {
                id: `w-${step}`,
                name: "fs_write",
                arguments: { path: "note.txt", content: "same" },
              },
            ],
          };
        }
        return { content: "idle", toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("persistent.start", {
      sessionId: "sess-ledger",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    const run = await waitForRun(
      client,
      "sess-ledger",
      (item) => item.state === "blocked",
      5000
    );
    expect(run.blockReason).toBe("repeated_side_effect");
    expect(fs.readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("same");
  });

  it("blocks a stuck mock that repeats the same tool call", async () => {
    const provider: LlmProvider = {
      id: "persist-stuck",
      async complete() {
        return {
          content: "again",
          toolCalls: [
            { id: "r1", name: "fs_read", arguments: { path: "missing.txt" } },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    fs.writeFileSync(path.join(workspace, "missing.txt"), "hello\n");
    await client.rpc("persistent.start", {
      sessionId: "sess-stuck",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      budget: { stuckRounds: 3, maxRounds: 8 },
    });
    const run = await waitForRun(
      client,
      "sess-stuck",
      (item) => item.state === "blocked",
      5000
    );
    expect(run.blockReason).toBe("stuck_repeated_tool_calls");
  });
});
