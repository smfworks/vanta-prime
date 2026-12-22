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
  let last: Record<string, unknown> | undefined;
  while (Date.now() < deadline) {
    const status = await client.rpc("persistent.status", { sessionId });
    const run = status.result as Record<string, unknown> | undefined;
    if (run && predicate(run)) return run;
    last = run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for persistent run state: ${JSON.stringify({
      state: last?.state,
      pauseReason: last?.pauseReason,
      compactionCount: last?.compactionCount,
      roundsCompleted: (last?.usage as { roundsCompleted?: number } | undefined)?.roundsCompleted,
    })}`
  );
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

  it("sleeps for a bounded persistent_wait and then continues", async () => {
    let step = 0;
    const provider: LlmProvider = {
      id: "persist-wait",
      async complete() {
        if (step++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "wait-1",
                name: "persistent_wait",
                arguments: { durationMs: 1000, reason: "backoff" },
              },
            ],
          };
        }
        return {
          content: "",
          toolCalls: [
            { id: "fin-1", name: "persistent_finish", arguments: { summary: "waited" } },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    const startedAt = Date.now();
    await client.rpc("persistent.start", {
      sessionId: "sess-wait",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      allowUnverifiedCompletion: true,
    });
    const waiting = await waitForRun(
      client,
      "sess-wait",
      (item) => typeof item.waitingUntil === "string",
      3000
    );
    expect(waiting.waitReason).toBe("backoff");
    const run = await waitForRun(
      client,
      "sess-wait",
      (item) => item.state === "completed",
      5000
    );
    expect(run.state).toBe("completed");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(900);
    const audit = await client.rpc("audit.tail", { limit: 50 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "PERSISTENT_WAIT_STARTED")).toBe(true);
    expect(events.some((event) => event.code === "PERSISTENT_WAIT_COMPLETED")).toBe(true);
  });

  it("interrupts persistent_wait immediately on pause or human prompt", async () => {
    const provider: LlmProvider = {
      id: "persist-wait-interrupt",
      async complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("human-now")) {
          return { content: "human handled", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "wait-long",
              name: "persistent_wait",
              arguments: { durationMs: 20_000, reason: "hold" },
            },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-wait-pause",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await waitForRun(
      client,
      "sess-wait-pause",
      (item) => typeof item.waitingUntil === "string",
      3000
    );
    const pausedAt = Date.now();
    const paused = await client.rpc("persistent.pause", { sessionId: "sess-wait-pause" });
    expect((paused.result as { state: string }).state).toBe("paused");
    expect(Date.now() - pausedAt).toBeLessThan(1500);
    expect((paused.result as { waitingUntil?: string | null }).waitingUntil ?? null).toBeNull();

    await client.rpc("persistent.start", {
      sessionId: "sess-wait-human",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await waitForRun(
      client,
      "sess-wait-human",
      (item) => typeof item.waitingUntil === "string",
      3000
    );
    const humanAt = Date.now();
    const human = await client.rpc("agent.prompt", {
      sessionId: "sess-wait-human",
      prompt: "human-now",
    });
    expect(human.error).toBeUndefined();
    expect(Date.now() - humanAt).toBeLessThan(2000);
    await client.rpc("persistent.stop", { sessionId: "sess-wait-human" });
  });

  it("does not auto-resume a waiting run across gateway restart", async () => {
    const provider: LlmProvider = {
      id: "persist-wait-restart",
      async complete() {
        return {
          content: "",
          toolCalls: [
            {
              id: "wait-restart",
              name: "persistent_wait",
              arguments: { durationMs: 30_000, reason: "hold" },
            },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-wait-restart",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await waitForRun(
      client,
      "sess-wait-restart",
      (item) => typeof item.waitingUntil === "string",
      3000
    );
    client.close();
    await handle.close();
    await start(provider);
    const next = await connect();
    const paused = await waitForRun(
      next,
      "sess-wait-restart",
      (item) => item.state === "paused"
    );
    expect(paused.pauseReason).toBe("gateway_restarted");
    expect(paused.waitingUntil ?? null).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const still = await next.rpc("persistent.status", { sessionId: "sess-wait-restart" });
    expect((still.result as { state: string }).state).toBe("paused");
  });

  it("runs read-only specialists, blocks writes, honors local slots, and accounts tokens", async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    let parentConsulted = false;
    const provider: LlmProvider = {
      id: "persist-specialists",
      async complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        const text = lastUser?.content ?? "";
        if (text.includes("You are a read-only specialist.")) {
          inFlight += 1;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 60));
          inFlight -= 1;
          const toolNames = (req.tools ?? []).map((tool) => tool.name);
          expect(toolNames).toContain("fs_read");
          expect(toolNames).not.toContain("persistent_consult_specialists");
          expect(toolNames).not.toContain("persistent_wait");
          if (text.includes("try-write")) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "bad-write",
                  name: "fs_write",
                  arguments: { path: "hacked.txt", content: "nope" },
                },
              ],
              usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 },
            };
          }
          return {
            content: '{"summary":"read ok","notes":[]}',
            toolCalls: [],
            usage: { promptTokens: 9, completionTokens: 5, totalTokens: 14 },
          };
        }
        if (!parentConsulted) {
          parentConsulted = true;
          return {
            content: "",
            toolCalls: [
              {
                id: "consult-1",
                name: "persistent_consult_specialists",
                arguments: {
                  tasks: [
                    {
                      role: "reader",
                      prompt: "inspect notes",
                      allowedTools: ["fs_read", "fs_write", "shell_exec"],
                    },
                    { role: "writer", prompt: "try-write", allowedTools: ["fs_read"] },
                  ],
                },
              },
            ],
          };
        }
        return {
          content: "",
          toolCalls: [
            { id: "fin-sp", name: "persistent_finish", arguments: { summary: "consulted" } },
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
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    fs.writeFileSync(path.join(workspace, "notes.txt"), "hello\n");
    await client.rpc("persistent.start", {
      sessionId: "sess-specialists",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      allowUnverifiedCompletion: true,
    });
    const run = await waitForRun(
      client,
      "sess-specialists",
      (item) => item.state === "completed",
      8000
    );
    expect(run.concurrencySlots).toBe(1);
    expect(Number(run.specialistCount)).toBeGreaterThanOrEqual(2);
    expect(maxConcurrent).toBe(1);
    expect(fs.existsSync(path.join(workspace, "hacked.txt"))).toBe(false);
    expect((run.usage as { totalTokens: number }).totalTokens).toBeGreaterThan(14);
    const audit = await client.rpc("audit.tail", { limit: 80 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "PERSISTENT_SPECIALIST_STARTED")).toBe(true);
    expect(events.some((event) => event.code === "PERSISTENT_SPECIALIST_COMPLETED")).toBe(true);
  });

  it("aborts specialist work when the persistent run is paused", async () => {
    let specialistStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      specialistStarted = resolve;
    });
    const provider: LlmProvider = {
      id: "persist-specialist-pause",
      complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a read-only specialist.")) {
          specialistStarted?.();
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
        }
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: "consult-pause",
              name: "persistent_consult_specialists",
              arguments: {
                tasks: [{ role: "reader", prompt: "hang", allowedTools: ["fs_read"] }],
              },
            },
          ],
        });
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-specialist-pause",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await started;
    const paused = await client.rpc("persistent.pause", {
      sessionId: "sess-specialist-pause",
    });
    expect((paused.result as { state: string }).state).toBe("paused");
    const audit = await client.rpc("audit.tail", { limit: 50 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "PERSISTENT_SPECIALIST_ABORTED")).toBe(true);
  });

  it("compacts long history, keeps the raw transcript, and audits PERSISTENT_COMPACTED", async () => {
    let rounds = 0;
    const seenHistory: string[] = [];
    const provider: LlmProvider = {
      id: "persist-compact",
      async complete(req) {
        rounds += 1;
        seenHistory.push(req.messages.map((message) => message.content).join("\n"));
        if (rounds >= 10) {
          return {
            content: "",
            toolCalls: [
              { id: "fin-c", name: "persistent_finish", arguments: { summary: "compacted" } },
            ],
          };
        }
        return {
          content: `round ${"alpha bravo charlie delta echo foxtrot golf ".repeat(8)} ${"xyz".repeat(rounds)}`,
          toolCalls: [],
        };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("persistent.start", {
      sessionId: "sess-compact",
      origin: "operator_console",
      profile: "local",
      prompt: `start-${"z".repeat(800)}`,
      contract: CONTRACT,
      allowUnverifiedCompletion: true,
      compactionThresholdChars: 1000,
      budget: { stuckRounds: 20, maxRounds: 20 },
    });
    const compacted = await waitForRun(
      client,
      "sess-compact",
      (item) => Number(item.compactionCount) > 0,
      8000
    );
    expect(Number(compacted.compactionCount)).toBeGreaterThan(0);
    const transcriptPath = path.join(workspace, "sessions", "sess-compact.jsonl");
    const transcript = fs.readFileSync(transcriptPath, "utf8");
    expect(transcript).toContain("start-");
    expect(transcript.split("\n").filter(Boolean).length).toBeGreaterThan(4);
    const checkpoint = JSON.parse(
      fs.readFileSync(path.join(workspace, "sessions", "sess-compact.compaction.json"), "utf8")
    ) as { summary: string };
    expect(checkpoint.summary).toContain("Completion contract:");
    expect(checkpoint.summary).toContain(CONTRACT.outcome);
    expect(checkpoint.summary).toContain("Side-effect ledger");
    const historyDeadline = Date.now() + 3000;
    while (
      Date.now() < historyDeadline &&
      !seenHistory.some((text) => text.includes("COMPACTION CHECKPOINT"))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(seenHistory.some((text) => text.includes("COMPACTION CHECKPOINT"))).toBe(true);
    const audit = await client.rpc("audit.tail", { limit: 80 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "PERSISTENT_COMPACTED")).toBe(true);
    const verify = await client.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
    expect(compacted.sessionId).toBe("sess-compact");
    await client.rpc("persistent.stop", { sessionId: "sess-compact" });
  }, 15_000);

  it("updates the task ledger only during an active persistent run", async () => {
    const seenTools: string[][] = [];
    let step = 0;
    const provider: LlmProvider = {
      id: "persist-plan",
      async complete(req) {
        seenTools.push((req.tools ?? []).map((tool) => tool.name));
        if (step++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "plan-1",
                name: "persistent_plan_update",
                arguments: {
                  planSummary: "Write then verify the note",
                  steps: [
                    {
                      id: "write",
                      title: "Write note",
                      status: "in_progress",
                      evidence: [
                        {
                          kind: "file",
                          ref: "note.txt",
                          note: "about to write",
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          };
        }
        return {
          content: "",
          toolCalls: [
            { id: "fin-plan", name: "persistent_finish", arguments: { summary: "planned" } },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    fs.writeFileSync(path.join(workspace, "note.txt"), "seed\n");
    await client.rpc("persistent.start", {
      sessionId: "sess-plan",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      allowUnverifiedCompletion: true,
    });
    const run = await waitForRun(
      client,
      "sess-plan",
      (item) => item.state === "completed",
      5000
    );
    expect(seenTools[0] ?? []).toContain("persistent_plan_update");
    const ledger = run.taskLedger as {
      planSummary: string;
      steps: Array<{ id: string; status: string; evidence: unknown[] }>;
    };
    expect(ledger.planSummary).toBe("Write then verify the note");
    expect(ledger.steps[0]?.status).toBe("in_progress");
    expect(ledger.steps[0]?.evidence.length).toBeGreaterThan(0);
    const audit = await client.rpc("audit.tail", { limit: 80 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((event) => event.code === "PERSISTENT_PLAN_UPDATED")).toBe(true);
  });

  it("phase 4 exit: ledger, checkpoints, rollback, restart, kill, compaction, and audit", async () => {
    fs.writeFileSync(path.join(workspace, "note.txt"), "pre-round-2\n");
    let parentRound = 0;
    let childStarted: (() => void) | undefined;
    const childReady = new Promise<void>((resolve) => {
      childStarted = resolve;
    });
    const provider: LlmProvider = {
      id: "persist-phase4-exit",
      async complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a bounded subagent.")) {
          childStarted?.();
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
        }
        parentRound += 1;
        if (parentRound === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "plan-r1",
                name: "persistent_plan_update",
                arguments: {
                  planSummary: "Keep the original note, then mutate on round 2",
                  steps: [
                    {
                      id: "mutate",
                      title: "Mutate note on round 2",
                      status: "pending",
                      evidence: [{ kind: "file", ref: "note.txt", note: "seeded" }],
                    },
                  ],
                },
              },
            ],
          };
        }
        if (parentRound === 2) {
          return {
            content: `mutating ${"compact-me ".repeat(40)}`,
            toolCalls: [
              {
                id: "write-r2",
                name: "fs_write",
                arguments: { path: "note.txt", content: "mutated-on-round-2\n" },
              },
              {
                id: "plan-r2",
                name: "persistent_plan_update",
                arguments: {
                  steps: [
                    {
                      id: "mutate",
                      status: "completed",
                      evidence: [{ kind: "file", ref: "note.txt", note: "mutated" }],
                    },
                  ],
                },
              },
            ],
          };
        }
        return { content: `idle-${parentRound}-${"z".repeat(80)}`, toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("persistent.start", {
      sessionId: "sess-phase4",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      compactionThresholdChars: 400,
      budget: { stuckRounds: 20, maxRounds: 20 },
    });
    const afterRound2 = await waitForRun(
      client,
      "sess-phase4",
      (item) =>
        Number((item.usage as { roundsCompleted?: number } | undefined)?.roundsCompleted) >= 2 &&
        fs.existsSync(path.join(workspace, "note.txt")) &&
        fs.readFileSync(path.join(workspace, "note.txt"), "utf8") === "mutated-on-round-2\n",
      8000
    );
    const ledger = afterRound2.taskLedger as {
      planSummary: string;
      steps: Array<{ id: string; status: string; evidence: Array<{ kind: string }> }>;
    };
    expect(ledger.planSummary).toContain("original note");
    expect(ledger.steps[0]?.status).toBe("completed");
    expect(ledger.steps[0]?.evidence.some((item) => item.kind === "file")).toBe(true);
    const checkpoints = afterRound2.checkpoints as Array<{
      round: number;
      snapshotId: string;
    }>;
    expect(checkpoints.some((item) => item.round === 1)).toBe(true);
    expect(checkpoints.some((item) => item.round === 2)).toBe(true);
    const listed = await client.rpc("persistent.checkpoints", { sessionId: "sess-phase4" });
    expect(
      ((listed.result as { checkpoints: unknown[] }).checkpoints ?? []).length
    ).toBeGreaterThanOrEqual(2);
    const auditCreated = await client.rpc("audit.tail", { limit: 120 });
    expect(
      (auditCreated.result as { events: Array<{ code?: string }> }).events.some(
        (event) => event.code === "PERSISTENT_CHECKPOINT_CREATED"
      )
    ).toBe(true);

    const pausedForRollback = await client.rpc("persistent.pause", {
      sessionId: "sess-phase4",
    });
    expect((pausedForRollback.result as { state: string }).state).toBe("paused");

    const rolled = await client.rpc("persistent.rollback", {
      sessionId: "sess-phase4",
      round: 1,
    });
    expect(rolled.error).toBeUndefined();
    expect(fs.readFileSync(path.join(workspace, "note.txt"), "utf8")).toBe("pre-round-2\n");
    const pausedAfterRollback = await client.rpc("persistent.status", {
      sessionId: "sess-phase4",
    });
    expect((pausedAfterRollback.result as { state: string }).state).toBe("paused");
    expect(
      ((pausedAfterRollback.result as { taskLedger?: { planSummary?: string } }).taskLedger
        ?.planSummary ?? "")
    ).toContain("original note");
    const auditRestored = await client.rpc("audit.tail", { limit: 120 });
    expect(
      (auditRestored.result as { events: Array<{ code?: string }> }).events.some(
        (event) => event.code === "PERSISTENT_CHECKPOINT_RESTORED"
      )
    ).toBe(true);

    const resumed = await client.rpc("persistent.resume", { sessionId: "sess-phase4" });
    expect(resumed.error).toBeUndefined();
    const compacted = await waitForRun(
      client,
      "sess-phase4",
      (item) => Number(item.compactionCount) > 0,
      8000
    );
    expect(
      ((compacted.taskLedger as { planSummary?: string } | undefined)?.planSummary ?? "")
    ).toContain("original note");
    expect(((compacted.checkpoints as unknown[]) ?? []).length).toBeGreaterThanOrEqual(2);

    client.close();
    await handle.close();
    await start(provider);
    const next = await connect();
    const restarted = await waitForRun(
      next,
      "sess-phase4",
      (item) => item.state === "paused"
    );
    expect(restarted.pauseReason).toBe("gateway_restarted");
    expect(
      ((restarted.taskLedger as { planSummary?: string } | undefined)?.planSummary ?? "")
    ).toContain("original note");
    expect(((restarted.checkpoints as unknown[]) ?? []).length).toBeGreaterThanOrEqual(2);

    await next.rpc("persistent.start", {
      sessionId: "sess-phase4-kill",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
    });
    await waitForRun(next, "sess-phase4-kill", (item) => item.state === "active");
    const spawned = await next.rpc("subagent.spawn", {
      prompt: "hang-during-persistent",
      parentSessionId: "sess-phase4-kill",
      allowedCapabilities: ["filesystem.readWorkspace"],
      allowedTools: ["fs_read"],
      isolation: "in-process-restricted",
      wait: false,
    });
    expect(spawned.error).toBeUndefined();
    const childId = (spawned.result as { subagent: { id: string } }).subagent.id;
    await childReady;
    const paused = await next.rpc("persistent.pause", { sessionId: "sess-phase4-kill" });
    expect((paused.result as { state: string }).state).toBe("paused");
    const child = await next.rpc("subagent.status", { subagentId: childId });
    expect((child.result as { status: string }).status).toBe("killed");

    const verify = await next.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
    await next.rpc("persistent.stop", { sessionId: "sess-phase4" });
    await next.rpc("persistent.stop", { sessionId: "sess-phase4-kill" });
  }, 25_000);
});
