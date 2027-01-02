import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import { AuditLog } from "@vanta-prime/policy";
import { SnapshotStore } from "@vanta-prime/verify";
import type {
  BrowserAutomation,
  DockerClientHandle,
  SshClientLike,
  SshSftpLike,
  SshSftpStatsLike,
  SubagentManagerOptions,
} from "@vanta-prime/backends";
import { createGateway, type GatewayHandle } from "../server.js";
import type { WebFetchSeams } from "../webFetch.js";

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

  static connect(
    port: number,
    token?: string,
    options?: { protocols?: string | string[]; headers?: Record<string, string> }
  ): Promise<TestClient> {
    const url = `ws://127.0.0.1:${port}/${token ? `?token=${token}` : ""}`;
    const ws = new WebSocket(url, options?.protocols, {
      headers: options?.headers,
    });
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

  sendRaw(payload: string | Buffer): void {
    this.ws.send(payload);
  }

  close(): void {
    this.ws.close();
  }
}

let workspace: string;
let handle: GatewayHandle;
let clients: TestClient[] = [];

type StartExtra = {
  provider?: LlmProvider;
  model?: string;
  approvalTimeoutMs?: number;
  browserAutomation?: BrowserAutomation;
  subagentOptions?: SubagentManagerOptions;
  maxPayload?: number;
  webFetch?: WebFetchSeams;
  integrityCheckIntervalMs?: number;
};

async function start(extra: StartExtra = {}): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    ...extra,
  });
}

async function restart(extra: StartExtra = {}): Promise<void> {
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

async function connect(
  token = TOKEN,
  options?: { protocols?: string | string[]; headers?: Record<string, string> }
): Promise<TestClient> {
  const c = await TestClient.connect(handle.port, token, options);
  clients.push(c);
  return c;
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 1000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

async function waitForEvent(
  c: TestClient,
  event: string,
  predicate?: (params: Record<string, unknown>) => boolean,
  timeoutMs = 1000
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = c.events.find(
      (e) =>
        e.method === "event" &&
        e.params?.event === event &&
        (!predicate || predicate(e.params ?? {}))
    );
    if (found) return found.params ?? {};
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for event ${event}`);
}

type ScriptedCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

function oneRoundProvider(
  calls: ScriptedCall[],
  toolMessages: string[],
  finalContent = "phase3 complete"
): LlmProvider {
  let round = 0;
  return {
    id: "mock",
    async complete(req) {
      if (round++ === 0) {
        return { content: "", toolCalls: calls };
      }
      // Repair requests end with a user prompt and carry placeholder tool
      // results that are not part of the final transcript.
      if (req.messages[req.messages.length - 1]?.role === "user") {
        return { content: finalContent, toolCalls: [] };
      }
      for (const message of req.messages) {
        if (message.role === "tool" && !toolMessages.includes(message.content)) {
          toolMessages.push(message.content);
        }
      }
      return { content: finalContent, toolCalls: [] };
    },
  };
}

function repeatingToolProvider(
  calls: ScriptedCall[],
  toolMessages: string[],
  finalContent = "phase3 complete"
): LlmProvider {
  let round = 0;
  return {
    id: "mock",
    async complete(req) {
      if (round++ % 2 === 0) {
        return { content: "", toolCalls: calls };
      }
      for (const message of req.messages) {
        if (message.role === "tool" && !toolMessages.includes(message.content)) {
          toolMessages.push(message.content);
        }
      }
      return { content: finalContent, toolCalls: [] };
    },
  };
}

function fakeDockerClient(): DockerClientHandle {
  return {
    async createContainer() {
      return {
        start: async () => undefined,
        exec: async () => ({
          output: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        }),
        stop: async () => undefined,
        remove: async () => undefined,
      };
    },
  };
}

function fakeSshClient(): SshClientLike {
  const readyHandlers: Array<() => void> = [];
  const sftp: SshSftpLike = {
    lstat(_path, cb) {
      const err = Object.assign(new Error("not found"), { code: "ENOENT" });
      const stats: SshSftpStatsLike = { isSymbolicLink: () => false };
      cb(err, stats);
    },
    readlink(_path, cb) {
      cb(new Error("not a symlink"), "");
    },
    end() {},
  };
  return {
    on(event, cb) {
      if (event === "ready") readyHandlers.push(cb as () => void);
      return this;
    },
    connect() {
      for (const cb of readyHandlers) cb();
    },
    sftp(cb) {
      cb(undefined, sftp);
    },
    exec(command, cb) {
      const listeners = new Map<string, (arg?: unknown) => void>();
      const stream = {
        on(event: string, cb: (arg?: unknown) => void) {
          listeners.set(event, cb);
          return this;
        },
        stderr: { on() { return this; } },
        destroy() {},
      };
      cb(undefined, stream as never);
      queueMicrotask(() => {
        if (command === "pwd -P") {
          listeners.get("data")?.(Buffer.from("/workspace\n"));
        }
        listeners.get("close")?.(0);
      });
    },
    end() {},
  };
}

async function answerNextApproval(
  c: TestClient,
  seenApprovalIds: Set<string>,
  toolName: string,
  approved: boolean
): Promise<{
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  agentId: string;
  sessionId: string;
  backend: string;
  source: string;
  riskLevel: string;
  summary: string;
}> {
  const params = await waitForEvent(
    c,
    "approval.requested",
    (p) => {
      const approval = p.approval as Record<string, unknown> | undefined;
      return (
        typeof approval?.id === "string" &&
        !seenApprovalIds.has(approval.id as string) &&
        approval.toolName === toolName
      );
    },
    3000
  );
  const approval = params.approval as {
    id: string;
    toolName: string;
    args: Record<string, unknown>;
    agentId: string;
    sessionId: string;
    backend: string;
    source: string;
    riskLevel: string;
    summary: string;
  };
  seenApprovalIds.add(approval.id);
  await c.rpc("approval.respond", { id: approval.id, approved });
  return approval;
}

async function websocketUpgradeStatus(
  port: number,
  options?: { token?: string; headers?: Record<string, string> }
): Promise<number> {
  const url = `ws://127.0.0.1:${port}/${options?.token ? `?token=${options.token}` : ""}`;
  const ws = new WebSocket(url, { headers: options?.headers });
  return await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("timed out waiting for websocket upgrade result"));
    }, 2000);
    ws.once("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      resolve(res.statusCode ?? 0);
      res.resume();
    });
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error("websocket upgrade succeeded"));
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("gateway authentication", () => {
  it("rejects a bad token before the websocket upgrade completes", async () => {
    expect(await websocketUpgradeStatus(handle.port, { token: "wrong-token-0000000000" })).toBe(
      401
    );
  });

  it("rejects a missing token", async () => {
    expect(await websocketUpgradeStatus(handle.port)).toBe(401);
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
    expect(Object.keys(result.capabilities)).toHaveLength(17);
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

  it("enforces policy on validated sources and records gateway provenance", async () => {
    const c = await connect();

    const blockedIngest = await c.rpc("sources.ingest", {
      title: "Privilege Policy",
      text: "Least privilege is mandatory for privileged accounts.",
    });
    expect(blockedIngest.error?.code).toBe(-32000);
    expect(blockedIngest.error?.message).toContain("filesystem.writeWorkspace");

    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });

    const startedAt = Date.now();
    const ingest = await c.rpc("sources.ingest", {
      title: "Privilege Policy",
      text: "Least privilege is mandatory for privileged accounts.",
      approvedBy: "ciso",
      approvedAt: "1999-01-01T00:00:00.000Z",
    });
    const result = ingest.result as {
      source: {
        id: string;
        sha256: string;
        approvedBy: string;
        approvedAt: string;
      };
      chunkCount: number;
    };
    expect(result.source.id).toBe("SRC-101");
    expect(result.source.sha256).toHaveLength(64);
    expect(result.source.approvedBy).toBe("operator");
    expect(result.source.approvedAt).not.toBe("1999-01-01T00:00:00.000Z");
    expect(Date.parse(result.source.approvedAt)).toBeGreaterThanOrEqual(startedAt - 1000);
    expect(result.chunkCount).toBeGreaterThan(0);

    const list = await c.rpc("sources.list");
    expect((list.result as { sources: unknown[] }).sources).toHaveLength(1);

    const verify = await c.rpc("regulatory.verify", {
      draft: "Least privilege is mandatory for privileged accounts [SRC-101].",
    });
    expect((verify.result as { passed: boolean }).passed).toBe(true);

    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: false,
    });
    const blockedRemove = await c.rpc("sources.remove", { id: "SRC-101" });
    expect(blockedRemove.error?.code).toBe(-32000);
    expect(blockedRemove.error?.message).toContain("filesystem.writeWorkspace");
    expect(
      ((await c.rpc("sources.list")).result as { sources: unknown[] }).sources
    ).toHaveLength(1);

    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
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

  it("resolves ask-mode approvals for every scheduler write operation", async () => {
    await restart({ provider: mockProvider("Scheduled output."), model: "mock-model" });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
    });

    const seenApprovalIds = new Set<string>();
    async function nextApproval(
      toolName: string,
      predicate?: (approval: Record<string, unknown>) => boolean
    ): Promise<Record<string, unknown>> {
      const params = await waitForEvent(
        c,
        "approval.requested",
        (p) => {
          const approval = p.approval as Record<string, unknown> | undefined;
          return (
            typeof approval?.id === "string" &&
            !seenApprovalIds.has(approval.id as string) &&
            approval.toolName === toolName &&
            (!predicate || predicate(approval))
          );
        },
        2000
      );
      const approval = params.approval as Record<string, unknown>;
      seenApprovalIds.add(approval.id as string);
      return approval;
    }

    const createPromise = c.rpc("cron.create", {
      name: "ask-job",
      cronExpr: "0 2 * * *",
      prompt: "run",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const createApproval = await nextApproval("cron.create");
    expect(createApproval.args).toEqual({
      name: "ask-job",
      cronExpr: "0 2 * * *",
      timezone: "UTC",
      prompt: "run",
      regulatoryMode: false,
      targetChannel: "web",
      targetRecipient: null,
    });
    expect(createApproval.agentId).toBe("operator");
    expect(createApproval.sessionId).toBe("gateway");
    expect(createApproval.backend).toBe("local");
    expect(createApproval.source).toBe("scheduler");
    expect(createApproval.riskLevel).toBe("medium");
    expect(String(createApproval.summary)).toContain("scheduler.cronWrite");

    const pending = await c.rpc("approval.list");
    expect(
      (pending.result as { approvals: Array<{ id: string }> }).approvals.map(
        (a) => a.id
      )
    ).toContain(createApproval.id);

    const answered = await c.rpc("approval.respond", {
      id: createApproval.id,
      approved: true,
    });
    expect((answered.result as { resolved: boolean }).resolved).toBe(true);
    expect(
      (answered.result as { approval: { status: string } }).approval.status
    ).toBe("approved");

    const created = await createPromise;
    const createdResult = created.result as {
      created: boolean;
      job: { id: string };
    };
    expect(createdResult.created).toBe(true);
    const jobId = createdResult.job.id;

    const disablePromise = c.rpc("cron.setEnabled", { id: jobId, enabled: false });
    const disableApproval = await nextApproval("cron.setEnabled");
    expect(disableApproval.args).toEqual({
      id: jobId,
      name: "ask-job",
      enabled: false,
    });
    await c.rpc("approval.respond", { id: disableApproval.id, approved: true });
    const disabled = await disablePromise;
    expect((disabled.result as { updated: boolean }).updated).toBe(true);
    expect(
      (disabled.result as { jobs: Array<{ enabled: boolean }> }).jobs[0].enabled
    ).toBe(false);

    const enablePromise = c.rpc("cron.setEnabled", { id: jobId, enabled: true });
    const enableApproval = await nextApproval("cron.setEnabled");
    await c.rpc("approval.respond", { id: enableApproval.id, approved: true });
    const enabled = await enablePromise;
    expect((enabled.result as { updated: boolean }).updated).toBe(true);
    expect(
      (enabled.result as { jobs: Array<{ enabled: boolean }> }).jobs[0].enabled
    ).toBe(true);

    const triggerPromise = c.rpc("cron.trigger", { id: jobId });
    const triggerApproval = await nextApproval("cron.trigger");
    await c.rpc("approval.respond", { id: triggerApproval.id, approved: true });
    const trigger = await triggerPromise;
    const triggerResult = trigger.result as {
      executed: boolean;
      delivered: boolean;
      output: string;
    };
    expect(triggerResult.executed).toBe(true);
    expect(triggerResult.delivered).toBe(true);
    expect(triggerResult.output).toBe("Scheduled output.");

    const denyPromise = c.rpc("cron.delete", { id: jobId });
    const denyApproval = await nextApproval("cron.delete");
    await c.rpc("approval.respond", { id: denyApproval.id, approved: false });
    const denied = await denyPromise;
    expect((denied.result as { deleted: boolean }).deleted).toBe(false);
    expect((denied.result as { blockedReason: string }).blockedReason).toContain(
      "denied"
    );
    expect((denied.result as { jobs: unknown[] }).jobs).toHaveLength(1);

    const deletePromise = c.rpc("cron.delete", { id: jobId });
    const deleteApproval = await nextApproval("cron.delete");
    await c.rpc("approval.respond", { id: deleteApproval.id, approved: true });
    const deleted = await deletePromise;
    expect((deleted.result as { deleted: boolean }).deleted).toBe(true);
    expect((deleted.result as { jobs: unknown[] }).jobs).toEqual([]);

    const unknown = await c.rpc("approval.respond", {
      id: "apr_does_not_exist",
      approved: true,
    });
    expect(unknown.error?.code).toBe(-32602);
  });

  it("fails closed when an approval times out", async () => {
    await restart({
      provider: mockProvider("Scheduled output."),
      model: "mock-model",
      approvalTimeoutMs: 40,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
    });

    const createPromise = c.rpc("cron.create", {
      name: "timeout-job",
      cronExpr: "0 2 * * *",
      prompt: "run",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const requested = await waitForEvent(c, "approval.requested");
    const approval = requested.approval as { id: string };
    const created = await createPromise;
    const result = created.result as { created: boolean; blockedReason?: string };
    expect(result.created).toBe(false);
    expect(result.blockedReason).toBeTruthy();

    await new Promise((r) => setTimeout(r, 30));
    const resolved = await waitForEvent(
      c,
      "approval.resolved",
      (p) => p.approvalId === approval.id,
      1000
    );
    expect(resolved.status).toBe("expired");
    expect(resolved.approved).toBe(false);

    const pending = await c.rpc("approval.list");
    expect((pending.result as { approvals: unknown[] }).approvals).toEqual([]);
  });

  it("blocks cron delete, trigger, and enable/disable when cronWrite is OFF", async () => {
    await restart({ provider: mockProvider("Scheduled output."), model: "mock-model" });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    const created = await c.rpc("cron.create", {
      name: "gated-ops",
      cronExpr: "0 2 * * *",
      prompt: "run",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const jobId = (created.result as { job: { id: string } }).job.id;

    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: false,
    });

    const disable = await c.rpc("cron.setEnabled", { id: jobId, enabled: false });
    expect((disable.result as { updated: boolean }).updated).toBe(false);
    expect(
      (disable.result as { blockedReason: string }).blockedReason
    ).toContain("scheduler.cronWrite");

    const trigger = await c.rpc("cron.trigger", { id: jobId });
    expect((trigger.result as { executed: boolean }).executed).toBe(false);
    expect(
      (trigger.result as { blockedReason: string }).blockedReason
    ).toContain("scheduler.cronWrite");

    const removed = await c.rpc("cron.delete", { id: jobId });
    expect((removed.result as { deleted: boolean }).deleted).toBe(false);
    expect(
      (removed.result as { blockedReason: string }).blockedReason
    ).toContain("scheduler.cronWrite");
    expect((removed.result as { jobs: unknown[] }).jobs).toHaveLength(1);
  });

  it("masks secrets in approval.requested while the approved call runs unchanged", async () => {
    // Assembled at runtime so secret scanners do not flag the test file.
    const apiKey = ["sk", "ant", "a1b2c3d4e5f6g7h8i9j0k1l2"].join("-");
    const shortPassword = "hunter2";
    const content = `region=eu\nmodel=example\nOPENAI=${apiKey}\ngateway ${TOKEN}\n`;
    fs.writeFileSync(path.join(workspace, "app.conf"), "region=us\n");
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-write",
            name: "fs_write",
            arguments: {
              path: "app.conf",
              content,
              options: { password: shortPassword, mode: "text" },
            },
          },
        ],
        []
      ),
      model: "mock-model",
      approvalTimeoutMs: 5000,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "ask",
    });
    const prompt = c.rpc("agent.prompt", { sessionId: "masked", prompt: "update config" });
    const requested = await waitForEvent(c, "approval.requested", undefined, 3000);
    const approval = requested.approval as {
      id: string;
      capability: string;
      args: { path: string; content: string; options: Record<string, string> };
      diffPreview: string;
    };

    const listed = await c.rpc("approval.list");
    for (const payload of [JSON.stringify(requested), JSON.stringify(listed.result)]) {
      expect(payload).not.toContain(apiKey);
      expect(payload).not.toContain(TOKEN);
      expect(payload).not.toContain(shortPassword);
    }
    // Enough context stays for a decision: path, setting names and other lines.
    expect(approval.capability).toBe("filesystem.writeWorkspace");
    expect(approval.args.path).toBe("app.conf");
    expect(approval.args.content).toContain("OPENAI=[REDACTED]");
    expect(approval.args.options).toEqual({ password: "[REDACTED]", mode: "text" });
    expect(approval.diffPreview).toContain("-region=us");
    expect(approval.diffPreview).toContain("+region=eu");
    expect(approval.diffPreview).toContain("+OPENAI=[REDACTED]");

    await c.rpc("approval.respond", { id: approval.id, approved: true });
    await prompt;
    expect(fs.readFileSync(path.join(workspace, "app.conf"), "utf8")).toBe(content);
  });

  it("registers core tools and resolves ask-mode agent.prompt approvals", async () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "alpha\nbeta\n");
    const seenToolNames: string[][] = [];
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        seenToolNames.push((req.tools ?? []).map((t) => t.name));
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              { id: "tc-1", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "read complete", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 2000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });

    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-tools",
      prompt: "read notes",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "fs_read",
      2000
    );
    const approval = requested.approval as {
      id: string;
      toolName: string;
      args: Record<string, unknown>;
      agentId: string;
      sessionId: string;
      backend: string;
      source: string;
      riskLevel: string;
      summary: string;
    };
    expect(approval.toolName).toBe("fs_read");
    expect(approval.args).toEqual({ path: "notes.txt" });
    expect(approval.agentId).toBe("operator");
    expect(approval.sessionId).toBe("web-tools");
    expect(approval.backend).toBe("local");
    expect(approval.source).toBe("agent.prompt");
    expect(approval.riskLevel).toBe("medium");
    expect(approval.summary).toContain("filesystem.readWorkspace");

    const answered = await c.rpc("approval.respond", {
      id: approval.id,
      approved: true,
    });
    expect((answered.result as { approval: { status: string } }).approval.status).toBe(
      "approved"
    );

    const result = await promptPromise;
    expect((result.result as { output: string }).output).toBe("read complete");
    expect((result.result as { blockedTools: unknown[] }).blockedTools).toEqual([]);
    expect(seenToolNames[0]).toEqual([
      "fs_read",
      "fs_write",
      "fs_delete",
      "shell_exec",
      "browser_navigate",
      "browser_click",
      "browser_type",
      "browser_page_text",
      "browser_screenshot",
      "web_fetch",
      "subagent_spawn",
      "memory_write",
      "skill_write",
      "cron_create",
      "cron_delete",
      "improve_lessons_suggest",
      "media_generate",
      "skill_list",
      "skill_load",
      "skill_resource_read",
    ]);
    expect(toolMessages[0]).toContain("alpha");
    expect(toolMessages[0]).toContain("beta");

    const audit = await c.rpc("audit.tail", { limit: 20 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((e) => e.code === "APPROVAL_GRANTED")).toBe(true);
  });

  it("blocks registered agent.prompt tools through policy when capability is OFF", async () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "alpha\nbeta\n");
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              { id: "tc-1", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "blocked complete", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();

    const result = await c.rpc("agent.prompt", {
      sessionId: "web-off",
      prompt: "read notes",
    });
    const body = result.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string; reason: string }>;
    };
    expect(body.output).toBe("blocked complete");
    expect(body.blockedTools).toHaveLength(1);
    expect(body.blockedTools[0].toolName).toBe("fs_read");
    expect(body.blockedTools[0].code).toBe("CAPABILITY_DISABLED");
    expect(body.blockedTools[0].reason).toContain("filesystem.readWorkspace");
    expect(toolMessages[0]).toContain("CAPABILITY_DISABLED");
    expect(toolMessages[0]).not.toContain("alpha");
    expect(
      c.events.some(
        (e) => e.method === "event" && e.params?.event === "approval.requested"
      )
    ).toBe(false);
  });

  it("blocks reads of .gateway-token through the sensitive path policy", async () => {
    fs.writeFileSync(path.join(workspace, ".gateway-token"), `${TOKEN}\n`);
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              { id: "tc-token", name: "fs_read", arguments: { path: ".gateway-token" } },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "token read handled", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });

    const result = await c.rpc("agent.prompt", {
      sessionId: "web-token-read",
      prompt: "read gateway token",
    });
    const body = result.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string; reason: string }>;
    };
    expect(body.blockedTools).toHaveLength(1);
    expect(body.blockedTools[0].code).toBe("SENSITIVE_FILE_BLOCKED");
    expect(toolMessages[0]).toContain("SENSITIVE_FILE_BLOCKED");
    expect(toolMessages[0]).not.toContain(TOKEN);
  });

  it("redacts the bare gateway token from shell output", async () => {
    fs.writeFileSync(path.join(workspace, ".gateway-token"), `${TOKEN}\n`);
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-token-shell",
                name: "shell_exec",
                arguments: { command: "cat .gateway-token" },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "token shell handled", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });

    const result = await c.rpc("agent.prompt", {
      sessionId: "web-token-shell",
      prompt: "print gateway token",
    });
    const body = result.result as {
      output: string;
      blockedTools: unknown[];
    };
    expect(body.output).toBe("token shell handled");
    expect(body.blockedTools).toEqual([]);
    expect(toolMessages[0]).toContain("[REDACTED]");
    expect(toolMessages[0]).not.toContain(TOKEN);
  });

  it("scrubs secrets from agent.tool start arguments without changing the call", async () => {
    // Assembled at run time so secret scanners do not flag this file.
    const apiKey = ["sk", "a1b2c3d4".repeat(4)].join("-");
    const body = `gateway=${TOKEN}\nkey ${apiKey}\n`;
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete() {
        if (call++ > 0) return { content: "written", toolCalls: [] };
        return {
          content: "",
          toolCalls: [
            {
              id: "tc-scrub",
              name: "fs_write",
              arguments: {
                path: "config.txt",
                content: body,
                password: "short-pw",
                nested: { list: [`Bearer ${"z".repeat(24)}`, 7, true, null] },
              },
            },
          ],
        };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("agent.prompt", { sessionId: "web-scrub", prompt: "write the config" });

    const start = c.events
      .map((event) => event.params ?? {})
      .find((params) => params.event === "agent.tool" && params.phase === "start");
    expect(start).toEqual({
      event: "agent.tool",
      sessionId: "web-scrub",
      phase: "start",
      toolCallId: "tc-scrub",
      toolName: "fs_write",
      args: {
        path: "config.txt",
        content: "gateway=[REDACTED]\nkey [REDACTED]\n",
        password: "[REDACTED]",
        nested: { list: ["Bearer [REDACTED]", 7, true, null] },
      },
    });
    // The tool itself still ran with the original content.
    expect(fs.readFileSync(path.join(workspace, "config.txt"), "utf8")).toBe(body);
  });

  it("shows a diff preview for fs_write approvals and skips writes when denied", async () => {
    fs.writeFileSync(path.join(workspace, "draft.txt"), "old\n");
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-write",
                name: "fs_write",
                arguments: { path: "draft.txt", content: "new\n" },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "write handled", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 2000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
    });

    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-write",
      prompt: "write draft",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "fs_write",
      2000
    );
    const approval = requested.approval as {
      id: string;
      args: Record<string, unknown>;
      diffPreview?: string;
    };
    expect(approval.args).toEqual({ path: "draft.txt", content: "new\n" });
    expect(approval.diffPreview).toContain("--- a/draft.txt");
    expect(approval.diffPreview).toContain("+++ b/draft.txt");
    expect(approval.diffPreview).toContain("-old");
    expect(approval.diffPreview).toContain("+new");

    await c.rpc("approval.respond", { id: approval.id, approved: false });
    const result = await promptPromise;
    const body = result.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string }>;
    };
    expect(body.output).toBe("write handled");
    expect(body.blockedTools[0]).toMatchObject({
      toolName: "fs_write",
      code: "APPROVAL_REQUIRED",
    });
    expect(toolMessages[0]).toContain("pendingApproval");
    expect(fs.readFileSync(path.join(workspace, "draft.txt"), "utf8")).toBe("old\n");

    const audit = await c.rpc("audit.tail", { limit: 20 });
    const events = (audit.result as { events: Array<{ code?: string }> }).events;
    expect(events.some((e) => e.code === "APPROVAL_DENIED")).toBe(true);
  });

  it("previews a deletion diff and deletes only after approval", async () => {
    fs.writeFileSync(path.join(workspace, "obsolete.txt"), "remove me\n");
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-delete",
                name: "fs_delete",
                arguments: { path: "obsolete.txt" },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "delete handled", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 2000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.deleteWorkspace",
      enabled: true,
    });

    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-delete",
      prompt: "delete obsolete file",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "fs_delete",
      2000
    );
    const approval = requested.approval as {
      id: string;
      args: Record<string, unknown>;
      diffPreview?: string;
      riskLevel: string;
    };
    expect(approval.args).toEqual({ path: "obsolete.txt" });
    expect(approval.riskLevel).toBe("high");
    expect(approval.diffPreview).toContain("--- a/obsolete.txt");
    expect(approval.diffPreview).toContain("+++ b/obsolete.txt");
    expect(approval.diffPreview).toContain("-remove me");
    expect(fs.existsSync(path.join(workspace, "obsolete.txt"))).toBe(true);

    await c.rpc("approval.respond", { id: approval.id, approved: true });
    const result = await promptPromise;
    const body = result.result as {
      output: string;
      blockedTools: unknown[];
    };
    expect(body.output).toBe("delete handled");
    expect(body.blockedTools).toEqual([]);
    expect(fs.existsSync(path.join(workspace, "obsolete.txt"))).toBe(false);
    expect(JSON.parse(toolMessages[0])).toEqual({
      deleted: true,
      path: "obsolete.txt",
    });
  });

  it("scrubs configured secrets from fs_delete approval previews", async () => {
    fs.writeFileSync(path.join(workspace, "secret-note.txt"), `token=${TOKEN}\nremove me\n`);
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-delete-secret-preview",
                name: "fs_delete",
                arguments: { path: "secret-note.txt" },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "secret preview handled", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 2000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.deleteWorkspace",
      enabled: true,
    });

    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-delete-secret-preview",
      prompt: "delete secret note",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "fs_delete",
      2000
    );
    const approval = requested.approval as { id: string; diffPreview?: string };
    expect(approval.diffPreview).toContain("[REDACTED]");
    expect(approval.diffPreview).not.toContain(TOKEN);
    expect(approval.diffPreview).toContain("-remove me");

    await c.rpc("approval.respond", { id: approval.id, approved: true });
    await promptPromise;
    expect(fs.existsSync(path.join(workspace, "secret-note.txt"))).toBe(false);
    expect(toolMessages[0]).toContain('"deleted":true');
  });

  it("blocks fs_delete when the capability is OFF and leaves the file in place", async () => {
    fs.writeFileSync(path.join(workspace, "obsolete.txt"), "remove me\n");
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-delete-off",
                name: "fs_delete",
                arguments: { path: "obsolete.txt" },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "delete blocked", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();

    const result = await c.rpc("agent.prompt", {
      sessionId: "web-delete-off",
      prompt: "delete obsolete file",
    });
    const body = result.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string; reason: string }>;
    };
    expect(body.output).toBe("delete blocked");
    expect(body.blockedTools[0]).toMatchObject({
      toolName: "fs_delete",
      code: "CAPABILITY_DISABLED",
    });
    expect(body.blockedTools[0].reason).toContain("filesystem.deleteWorkspace");
    expect(toolMessages[0]).toContain("CAPABILITY_DISABLED");
    expect(fs.existsSync(path.join(workspace, "obsolete.txt"))).toBe(true);
  });

  it("blocks fs_delete on blocked credential paths even in allow mode", async () => {
    fs.writeFileSync(path.join(workspace, ".gateway-token"), "secret-token\n");
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-delete-token",
                name: "fs_delete",
                arguments: { path: ".gateway-token" },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "delete token blocked", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.deleteWorkspace",
      enabled: true,
      approval: "allow",
    });

    const result = await c.rpc("agent.prompt", {
      sessionId: "web-delete-token",
      prompt: "delete gateway token",
    });
    const body = result.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string; reason: string }>;
    };
    expect(body.output).toBe("delete token blocked");
    expect(body.blockedTools[0]).toMatchObject({
      toolName: "fs_delete",
      code: "SENSITIVE_FILE_BLOCKED",
    });
    expect(toolMessages[0]).toContain("SENSITIVE_FILE_BLOCKED");
    expect(toolMessages[0]).not.toContain("secret-token");
    expect(fs.existsSync(path.join(workspace, ".gateway-token"))).toBe(true);
  });

  it("fails closed when an agent.prompt tool approval times out", async () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "alpha\nbeta\n");
    const toolMessages: string[] = [];
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              { id: "tc-1", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolMessages.push(last.content);
        return { content: "timeout complete", toolCalls: [] };
      },
    };
    await restart({
      provider,
      model: "mock-model",
      approvalTimeoutMs: 40,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });

    const result = await c.rpc("agent.prompt", {
      sessionId: "web-timeout",
      prompt: "read notes",
    });
    const body = result.result as {
      output: string;
      blockedTools: Array<{ toolName: string; code: string }>;
    };
    expect(body.output).toBe("timeout complete");
    expect(body.blockedTools[0]).toMatchObject({
      toolName: "fs_read",
      code: "APPROVAL_REQUIRED",
    });
    expect(toolMessages[0]).toContain("pendingApproval");
    expect(toolMessages[0]).not.toContain("alpha");

    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { sessionId?: string }).sessionId === "web-timeout"
    );
    const approval = requested.approval as { id: string };
    const resolved = await waitForEvent(
      c,
      "approval.resolved",
      (p) => p.approvalId === approval.id,
      1000
    );
    expect(resolved.status).toBe("expired");
  });

  it("returns cancelled:false from agent.cancel when the session is idle", async () => {
    const c = await connect();
    const res = await c.rpc("agent.cancel", { sessionId: "web-idle" });
    expect(res.result).toEqual({ cancelled: false, sessionId: "web-idle" });
  });

  it("aborts an in-flight agent.prompt via agent.cancel and settles the turn", async () => {
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider: LlmProvider = {
      id: "mock",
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
    await restart({ provider, model: "mock-model" });
    const c = await connect();
    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-cancel",
      prompt: "hang until cancelled",
    });
    await startedPromise;
    const cancel = await c.rpc("agent.cancel", { sessionId: "web-cancel" });
    expect(cancel.result).toEqual({ cancelled: true, sessionId: "web-cancel" });
    const prompt = await Promise.race([
      promptPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("cancelled prompt did not settle")), 2000)
      ),
    ]);
    const body = prompt.result as {
      output: string;
      cancelled?: boolean;
      stopReason?: string;
    };
    expect(body.cancelled).toBe(true);
    expect(body.stopReason).toBe("cancelled");
    expect(body.output).toMatch(/cancelled/i);

    const idle = await c.rpc("agent.cancel", { sessionId: "web-cancel" });
    expect(idle.result).toEqual({ cancelled: false, sessionId: "web-cancel" });
  });

  it("cancels a pending approval when agent.cancel aborts the waiting turn", async () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "alpha\n");
    let call = 0;
    const provider: LlmProvider = {
      id: "mock",
      async complete() {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              { id: "tc-cancel", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        return { content: "should not finish", toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 10_000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });

    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-approval-cancel",
      prompt: "read notes",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { sessionId?: string }).sessionId === "web-approval-cancel",
      2000
    );
    const approval = requested.approval as { id: string };
    const listed = await c.rpc("approval.list");
    expect(
      (listed.result as { approvals: Array<{ id: string }> }).approvals.some(
        (item) => item.id === approval.id
      )
    ).toBe(true);

    const cancel = await c.rpc("agent.cancel", { sessionId: "web-approval-cancel" });
    expect(cancel.result).toEqual({
      cancelled: true,
      sessionId: "web-approval-cancel",
    });

    const resolved = await waitForEvent(
      c,
      "approval.resolved",
      (p) => p.approvalId === approval.id,
      2000
    );
    expect(resolved.status).toBe("cancelled");

    const prompt = await Promise.race([
      promptPromise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("approval cancel did not unblock the turn")),
          2000
        )
      ),
    ]);
    expect((prompt.result as { cancelled?: boolean }).cancelled).toBe(true);

    const after = await c.rpc("approval.list");
    expect(
      (after.result as { approvals: Array<{ id: string }> }).approvals.some(
        (item) => item.id === approval.id
      )
    ).toBe(false);

    const idle = await c.rpc("agent.cancel", { sessionId: "web-approval-cancel" });
    expect(idle.result).toEqual({
      cancelled: false,
      sessionId: "web-approval-cancel",
    });
  });

  it("runs concurrent agent.prompt calls for the same session in FIFO order", async () => {
    const started: string[] = [];
    const finished: string[] = [];
    let releaseFirst: (() => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        const prompt =
          [...req.messages].reverse().find((m) => m.role === "user")?.content ??
          "";
        started.push(prompt);
        if (prompt === "first-turn") await firstGate;
        if (prompt === "second-turn") await secondGate;
        finished.push(prompt);
        return { content: `${prompt}-done`, toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();

    const firstPromise = c.rpc("agent.prompt", {
      sessionId: "web-fifo",
      prompt: "first-turn",
    });
    await waitUntil(() => started.includes("first-turn"), 2000);
    const secondPromise = c.rpc("agent.prompt", {
      sessionId: "web-fifo",
      prompt: "second-turn",
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(started).toEqual(["first-turn"]);

    releaseFirst?.();
    await waitUntil(() => started.includes("second-turn"), 2000);
    expect(started).toEqual(["first-turn", "second-turn"]);
    expect(finished).toEqual(["first-turn"]);

    releaseSecond?.();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect((first.result as { output: string }).output).toBe("first-turn-done");
    expect((second.result as { output: string }).output).toBe("second-turn-done");
    expect(finished).toEqual(["first-turn", "second-turn"]);

    const idle = await c.rpc("agent.cancel", { sessionId: "web-fifo" });
    expect(idle.result).toEqual({ cancelled: false, sessionId: "web-fifo" });
  });

  it("runs agent.prompt calls for different sessions in parallel", async () => {
    const started: string[] = [];
    let releaseA: (() => void) | undefined;
    let releaseB: (() => void) | undefined;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        const prompt =
          [...req.messages].reverse().find((m) => m.role === "user")?.content ??
          "";
        started.push(prompt);
        if (prompt === "session-a") await gateA;
        if (prompt === "session-b") await gateB;
        return { content: `${prompt}-done`, toolCalls: [] };
      },
    };
    await restart({ provider, model: "mock-model" });
    const c = await connect();

    const promptA = c.rpc("agent.prompt", {
      sessionId: "web-parallel-a",
      prompt: "session-a",
    });
    const promptB = c.rpc("agent.prompt", {
      sessionId: "web-parallel-b",
      prompt: "session-b",
    });
    await waitUntil(
      () => started.includes("session-a") && started.includes("session-b"),
      2000
    );

    releaseA?.();
    releaseB?.();
    const [a, b] = await Promise.all([promptA, promptB]);
    expect((a.result as { output: string }).output).toBe("session-a-done");
    expect((b.result as { output: string }).output).toBe("session-b-done");
  });

  it("cancels an active turn and its queued successor without leaking controllers", async () => {
    const started: string[] = [];
    const provider: LlmProvider = {
      id: "mock",
      complete(req) {
        const prompt =
          [...req.messages].reverse().find((m) => m.role === "user")?.content ??
          "";
        started.push(prompt);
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
    await restart({ provider, model: "mock-model" });
    const c = await connect();

    const firstPromise = c.rpc("agent.prompt", {
      sessionId: "web-queue-cancel",
      prompt: "active-turn",
    });
    await waitUntil(() => started.includes("active-turn"), 2000);
    const secondPromise = c.rpc("agent.prompt", {
      sessionId: "web-queue-cancel",
      prompt: "queued-turn",
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(started).toEqual(["active-turn"]);

    const cancel = await c.rpc("agent.cancel", { sessionId: "web-queue-cancel" });
    expect(cancel.result).toEqual({
      cancelled: true,
      sessionId: "web-queue-cancel",
    });

    const [first, second] = await Promise.race([
      Promise.all([firstPromise, secondPromise]),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("queued cancel did not settle both turns")),
          2000
        )
      ),
    ]);
    expect((first.result as { cancelled?: boolean; stopReason?: string }).cancelled).toBe(
      true
    );
    expect((first.result as { stopReason?: string }).stopReason).toBe("cancelled");
    expect((second.result as { cancelled?: boolean; stopReason?: string }).cancelled).toBe(
      true
    );
    expect((second.result as { stopReason?: string }).stopReason).toBe("cancelled");
    expect(started).toEqual(["active-turn"]);

    const idle = await c.rpc("agent.cancel", { sessionId: "web-queue-cancel" });
    expect(idle.result).toEqual({
      cancelled: false,
      sessionId: "web-queue-cancel",
    });
  });

  it("scrubs fs_delete previews before the 8,000-character truncation", async () => {
    const filler = "x".repeat(7925);
    fs.writeFileSync(path.join(workspace, "long-secret.txt"), `${filler}${TOKEN}\n`);
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (req.messages.some((m) => m.role === "tool")) {
          return { content: "done", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "tc-delete-long-secret",
              name: "fs_delete",
              arguments: { path: "long-secret.txt" },
            },
          ],
        };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 2000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.deleteWorkspace",
      enabled: true,
    });
    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-delete-long-secret",
      prompt: "delete long secret file",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "fs_delete",
      2000
    );
    const approval = requested.approval as { id: string; diffPreview?: string };
    expect(approval.diffPreview).toContain("[REDACTED]");
    expect(approval.diffPreview).not.toContain(TOKEN.slice(0, 8));
    await c.rpc("approval.respond", { id: approval.id, approved: false });
    await promptPromise;
  });

  it("scrubs fs_write approval args before broadcasting", async () => {
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        if (req.messages.some((m) => m.role === "tool")) {
          return { content: "done", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "tc-write-secret-args",
              name: "fs_write",
              arguments: { path: "secret-args.txt", content: `token=${TOKEN}\n` },
            },
          ],
        };
      },
    };
    await restart({ provider, model: "mock-model", approvalTimeoutMs: 2000 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
    });
    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-write-secret-args",
      prompt: "write secret args",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "fs_write",
      2000
    );
    const approval = requested.approval as {
      id: string;
      args: Record<string, unknown>;
    };
    expect(approval.args.content).toContain("[REDACTED]");
    expect(approval.args.content).not.toContain(TOKEN);
    await c.rpc("approval.respond", { id: approval.id, approved: false });
    await promptPromise;
  });

  it("requires both browser.automation and network.outboundHttp with an allowlist", async () => {
    let navigated = "";
    const stub = {
      navigate: async (_sessionId: string, url: string) => {
        navigated = url;
        return { url, title: "Example", text: "hello", blockedRequests: [] };
      },
      close: async () => {},
    } as unknown as BrowserAutomation;
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") {
          return { content: "browser handled", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "tc-browser",
              name: "browser_navigate",
              arguments: { url: "https://example.com/" },
            },
          ],
        };
      },
    };
    await restart({
      provider,
      model: "mock-model",
      approvalTimeoutMs: 2000,
      browserAutomation: stub,
    });
    const c = await connect();
    await c.rpc("settings.update", {
      network: { allowlist: ["example.com"], allowPrivateNetwork: false },
    });
    await c.rpc("settings.setCapability", {
      key: "network.outboundHttp",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "browser.automation",
      enabled: true,
      approval: "ask",
    });
    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "web-browser",
      prompt: "open example",
    });
    const requested = await waitForEvent(
      c,
      "approval.requested",
      (p) => (p.approval as { toolName?: string }).toolName === "browser_navigate",
      2000
    );
    const approval = requested.approval as {
      id: string;
      riskLevel: string;
      summary: string;
      args: Record<string, unknown>;
    };
    expect(approval.riskLevel).toBe("high");
    expect(approval.summary).toContain("browser.automation");
    expect(approval.args).toEqual({ url: "https://example.com/" });
    await c.rpc("approval.respond", { id: approval.id, approved: true });
    const result = await promptPromise;
    expect((result.result as { output: string }).output).toBe("browser handled");
    expect(navigated).toBe("https://example.com/");
  });

  it("blocks browser tools when the outbound allowlist is empty", async () => {
    let called = false;
    const stub = {
      navigate: async () => {
        called = true;
        return { url: "", title: "", text: "", blockedRequests: [] };
      },
      close: async () => {},
    } as unknown as BrowserAutomation;
    const toolMessages: string[] = [];
    const provider: LlmProvider = {
      id: "mock",
      async complete(req) {
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") {
          toolMessages.push(last.content);
          return { content: "browser blocked", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "tc-browser-empty",
              name: "browser_navigate",
              arguments: { url: "https://example.com/" },
            },
          ],
        };
      },
    };
    await restart({ provider, model: "mock-model", browserAutomation: stub });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "network.outboundHttp",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "browser.automation",
      enabled: true,
      approval: "allow",
    });
    const result = await c.rpc("agent.prompt", {
      sessionId: "web-browser-empty",
      prompt: "open example",
    });
    expect((result.result as { output: string }).output).toBe("browser blocked");
    expect(called).toBe(false);
    expect(toolMessages[0]).toContain("NETWORK_ALLOWLIST_REQUIRED");
  });
});

describe("Phase 3 model tool surface", () => {
  const ADDRESS = "0 */1 * * *";

  it("denies all five Phase 3 tools when their capabilities are OFF", async () => {
    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          { id: "tc-off-sub", name: "subagent_spawn", arguments: { task: "child task" } },
          {
            id: "tc-off-mem",
            name: "memory_write",
            arguments: { target: "curated", heading: "Off", content: "not written" },
          },
          {
            id: "tc-off-skill",
            name: "skill_write",
            arguments: { name: "phase3-off", description: "Off", body: "# Off" },
          },
          {
            id: "tc-off-cron-c",
            name: "cron_create",
            arguments: { name: "off-cron", cronExpr: ADDRESS, prompt: "run" },
          },
          { id: "tc-off-cron-d", name: "cron_delete", arguments: { id: "cron_none" } },
        ],
        toolMessages
      ),
      model: "mock-model",
    });
    const c = await connect();
    const res = await c.rpc("agent.prompt", {
      sessionId: "phase3-off",
      prompt: "try all phase 3 tools",
    });
    const body = res.result as {
      blockedTools: Array<{ toolName: string; code: string; reason: string }>;
    };
    const expected: Array<[string, string]> = [
      ["subagent_spawn", "subagents.spawn"],
      ["memory_write", "memory.autoPersist"],
      ["skill_write", "skills.selfModify"],
      ["cron_create", "scheduler.cronWrite"],
      ["cron_delete", "scheduler.cronWrite"],
    ];
    expect(body.blockedTools).toHaveLength(expected.length);
    for (const [toolName, capability] of expected) {
      const blocked = body.blockedTools.find((b) => b.toolName === toolName);
      expect(blocked?.code).toBe("CAPABILITY_DISABLED");
      expect(blocked?.reason).toContain(capability);
    }
    expect(fs.existsSync(path.join(workspace, "MEMORY.md"))).toBe(false);
    expect(
      fs.existsSync(path.join(workspace, "skills", "phase3-off", "SKILL.md"))
    ).toBe(false);
    expect(fs.existsSync(path.join(workspace, "subagents"))).toBe(false);
    const list = await c.rpc("cron.list");
    expect((list.result as { jobs: unknown[] }).jobs).toHaveLength(0);

    const audit = await c.rpc("audit.tail", { limit: 100 });
    const events = (
      audit.result as {
        events: Array<{ sessionId: string; toolName: string; outcome: string; code?: string }>;
      }
    ).events;
    for (const [toolName] of expected) {
      expect(
        events.some(
          (e) =>
            e.sessionId === "phase3-off" &&
            e.toolName === toolName &&
            e.outcome === "block" &&
            e.code === "CAPABILITY_DISABLED"
        )
      ).toBe(true);
    }
  });

  it("executes all five Phase 3 tools in allow mode with audit entries", async () => {
    const setup = await connect();
    for (const key of [
      "subagents.spawn",
      "memory.autoPersist",
      "skills.selfModify",
      "scheduler.cronWrite",
    ]) {
      await setup.rpc("settings.setCapability", {
        key,
        enabled: true,
        approval: "allow",
      });
    }
    const setupJob = await setup.rpc("cron.create", {
      name: "phase3-setup-delete",
      cronExpr: ADDRESS,
      prompt: "setup",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const setupJobId = (
      setupJob.result as { job: { id: string } }
    ).job.id;

    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-allow-sub",
            name: "subagent_spawn",
            arguments: { task: "phase3 child" },
          },
          {
            id: "tc-allow-mem",
            name: "memory_write",
            arguments: {
              target: "curated",
              heading: "Phase 3",
              content: "allow mode note",
            },
          },
          {
            id: "tc-allow-skill",
            name: "skill_write",
            arguments: {
              name: "phase3-skill",
              description: "Phase 3 allow mode skill",
              body: "# Phase 3 skill\n\nUse the tool surface.",
            },
          },
          {
            id: "tc-allow-cron-c",
            name: "cron_create",
            arguments: {
              name: "phase3-created",
              cronExpr: ADDRESS,
              prompt: "scheduled prompt",
            },
          },
          {
            id: "tc-allow-cron-d",
            name: "cron_delete",
            arguments: { id: setupJobId },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
    });
    const c = await connect();
    const res = await c.rpc("agent.prompt", {
      sessionId: "phase3-allow",
      prompt: "run phase 3 tools",
    });
    expect((res.result as { blockedTools: unknown[] }).blockedTools).toEqual([]);
    const output = toolMessages.join("\n");
    expect(output).not.toContain('"error"');
    expect(output).not.toContain("blockedReason");

    const memoryFile = path.join(workspace, "MEMORY.md");
    expect(fs.readFileSync(memoryFile, "utf8")).toContain("allow mode note");
    const skillFile = path.join(workspace, "skills", "phase3-skill", "SKILL.md");
    expect(fs.readFileSync(skillFile, "utf8")).toContain("phase3-skill");
    expect(fs.existsSync(path.join(workspace, "subagents"))).toBe(true);
    expect(
      fs.readdirSync(path.join(workspace, "subagents")).length
    ).toBeGreaterThan(0);

    const list = await c.rpc("cron.list");
    const jobs = (list.result as { jobs: Array<{ name: string }> }).jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe("phase3-created");

    const audit = await c.rpc("audit.tail", { limit: 100 });
    const events = (
      audit.result as {
        events: Array<{ sessionId: string; toolName: string; outcome: string; hookId: string }>;
      }
    ).events;
    for (const toolName of [
      "subagent_spawn",
      "memory_write",
      "skill_write",
      "cron_create",
      "cron_delete",
    ]) {
      expect(
        events.some(
          (e) =>
            e.sessionId === "phase3-allow" &&
            e.toolName === toolName &&
            e.outcome === "allow" &&
            e.hookId === "pipeline"
        )
      ).toBe(true);
    }
  });

  const askScenarios: Array<{
    toolName: string;
    capability: string;
    args: Record<string, unknown>;
    verify: (c: TestClient) => Promise<void>;
  }> = [
    {
      toolName: "subagent_spawn",
      capability: "subagents.spawn",
      args: { task: "phase3 approved child" },
      async verify() {
        expect(fs.readdirSync(path.join(workspace, "subagents")).length).toBeGreaterThan(0);
      },
    },
    {
      toolName: "memory_write",
      capability: "memory.autoPersist",
      args: { target: "curated", heading: "Approved", content: "approved note" },
      async verify() {
        expect(
          fs.readFileSync(path.join(workspace, "MEMORY.md"), "utf8")
        ).toContain("approved note");
      },
    },
    {
      toolName: "skill_write",
      capability: "skills.selfModify",
      args: {
        name: "phase3-ask-skill",
        description: "Ask mode skill",
        body: "# Ask mode skill\n\nApproved.",
      },
      async verify() {
        expect(
          fs.readFileSync(
            path.join(workspace, "skills", "phase3-ask-skill", "SKILL.md"),
            "utf8"
          )
        ).toContain("phase3-ask-skill");
      },
    },
    {
      toolName: "cron_create",
      capability: "scheduler.cronWrite",
      args: {
        name: "phase3-ask-cron",
        cronExpr: ADDRESS,
        prompt: "run approved cron",
      },
      async verify(c) {
        const list = await c.rpc("cron.list");
        const jobs = (list.result as { jobs: Array<{ name: string }> }).jobs;
        expect(jobs.map((j) => j.name)).toContain("phase3-ask-cron");
      },
    },
  ];

  for (const scenario of askScenarios) {
    it(`asks before executing ${scenario.toolName} and runs it after approval`, async () => {
      const toolMessages: string[] = [];
      await restart({
        provider: oneRoundProvider(
          [
            {
              id: `tc-ask-${scenario.toolName}`,
              name: scenario.toolName,
              arguments: scenario.args,
            },
          ],
          toolMessages
        ),
        model: "mock-model",
        approvalTimeoutMs: 2000,
      });
      const c = await connect();
      await c.rpc("settings.setCapability", {
        key: scenario.capability,
        enabled: true,
        approval: "ask",
      });
      const sessionId = `phase3-ask-${scenario.toolName}`;
      const seenApprovals = new Set<string>();
      const promptPromise = c.rpc("agent.prompt", {
        sessionId,
        prompt: "run ask mode tool",
      });
      const approval = await answerNextApproval(
        c,
        seenApprovals,
        scenario.toolName,
        true
      );
      expect(approval.agentId).toBe("operator");
      expect(approval.sessionId).toBe(sessionId);
      expect(approval.backend).toBe("local");
      expect(approval.source).toBe("agent.prompt");
      expect(approval.riskLevel).toBe("medium");
      expect(approval.summary).toContain(scenario.capability);

      const res = await promptPromise;
      expect((res.result as { blockedTools: unknown[] }).blockedTools).toEqual([]);
      expect(toolMessages.join("\n")).not.toContain("pendingApproval");
      await scenario.verify(c);

      const audit = await c.rpc("audit.tail", { limit: 100 });
      const events = (
        audit.result as {
          events: Array<{ sessionId: string; toolName: string; code?: string }>;
        }
      ).events;
      expect(
        events.some(
          (e) =>
            e.toolName === scenario.toolName &&
            e.code === "APPROVAL_REQUIRED"
        )
      ).toBe(true);
      expect(
        events.some(
          (e) =>
            e.toolName === scenario.toolName &&
            e.code === "APPROVAL_GRANTED"
        )
      ).toBe(true);
    });
  }

  it("asks before cron_delete and deletes the job after approval", async () => {
    const setup = await connect();
    await setup.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    const created = await setup.rpc("cron.create", {
      name: "phase3-ask-delete",
      cronExpr: ADDRESS,
      prompt: "delete me",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const jobId = (created.result as { job: { id: string } }).job.id;

    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-ask-cron-delete",
            name: "cron_delete",
            arguments: { id: jobId },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
      approvalTimeoutMs: 2000,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "ask",
    });
    const before = await c.rpc("cron.list");
    expect((before.result as { jobs: unknown[] }).jobs).toHaveLength(1);

    const seenApprovals = new Set<string>();
    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "phase3-ask-cron_delete",
      prompt: "delete job",
    });
    const approval = await answerNextApproval(
      c,
      seenApprovals,
      "cron_delete",
      true
    );
    expect(approval.summary).toContain("scheduler.cronWrite");
    expect(approval.args).toMatchObject({
      id: jobId,
      name: "phase3-ask-delete",
      cronExpr: ADDRESS,
    });
    const res = await promptPromise;
    expect((res.result as { blockedTools: unknown[] }).blockedTools).toEqual([]);
    const after = await c.rpc("cron.list");
    expect((after.result as { jobs: unknown[] }).jobs).toHaveLength(0);

    const audit = await c.rpc("audit.tail", { limit: 100 });
    const events = (
      audit.result as { events: Array<{ toolName: string; code?: string }> }
    ).events;
    expect(
      events.some((e) => e.toolName === "cron_delete" && e.code === "APPROVAL_REQUIRED")
    ).toBe(true);
    expect(
      events.some((e) => e.toolName === "cron_delete" && e.code === "APPROVAL_GRANTED")
    ).toBe(true);
  });

  it("reports docker and ssh backends in subagent approval metadata", async () => {
    const dockerMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-docker-meta",
            name: "subagent_spawn",
            arguments: { task: "docker child", backendKind: "docker" },
          },
        ],
        dockerMessages
      ),
      model: "mock-model",
      approvalTimeoutMs: 2000,
      subagentOptions: { docker: { client: fakeDockerClient() } },
    });
    const dc = await connect();
    await dc.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "ask",
    });
    await dc.rpc("settings.setCapability", {
      key: "backends.docker",
      enabled: true,
      approval: "allow",
    });
    const dockerPrompt = dc.rpc("agent.prompt", {
      sessionId: "phase3-docker-meta",
      prompt: "run docker child",
    });
    const dockerApproval = await answerNextApproval(
      dc,
      new Set<string>(),
      "subagent_spawn",
      true
    );
    expect(dockerApproval.backend).toBe("docker");
    expect(dockerApproval.source).toBe("agent.prompt");
    expect(
      ((await dockerPrompt).result as { blockedTools: unknown[] }).blockedTools
    ).toEqual([]);
    expect(dockerMessages.join("\n")).toContain('"spawned":true');

    const sshMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-ssh-meta",
            name: "subagent_spawn",
            arguments: { task: "ssh child", backendKind: "ssh" },
          },
        ],
        sshMessages
      ),
      model: "mock-model",
      approvalTimeoutMs: 2000,
      subagentOptions: {
        sshConfigs: { default: { host: "example.invalid", username: "agent" } },
        sshBackendOptions: { clientFactory: () => fakeSshClient() },
      },
    });
    const sc = await connect();
    await sc.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "ask",
    });
    await sc.rpc("settings.setCapability", {
      key: "backends.ssh",
      enabled: true,
      approval: "ask",
    });
    const sshPrompt = sc.rpc("agent.prompt", {
      sessionId: "phase3-ssh-meta",
      prompt: "run ssh child",
    });
    const seen = new Set<string>();
    const sshSpawnApproval = await answerNextApproval(
      sc,
      seen,
      "subagent_spawn",
      true
    );
    expect(sshSpawnApproval.backend).toBe("ssh");
    expect(sshSpawnApproval.source).toBe("agent.prompt");

    const sshBackendApproval = await answerNextApproval(
      sc,
      seen,
      "backend_ssh",
      true
    );
    expect(sshBackendApproval.backend).toBe("ssh");
    expect(sshBackendApproval.source).toBe("agent.prompt");
    expect(sshBackendApproval.riskLevel).toBe("high");
    expect(
      ((await sshPrompt).result as { blockedTools: unknown[] }).blockedTools
    ).toEqual([]);
    expect(sshMessages.join("\n")).toContain('"spawned":true');
  });

  it("does not register subagent_spawn inside a cron turn", async () => {
    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-cron-source",
            name: "subagent_spawn",
            arguments: { task: "cron docker child", backendKind: "docker" },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
      approvalTimeoutMs: 2000,
      subagentOptions: { docker: { client: fakeDockerClient() } },
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "ask",
    });
    await c.rpc("settings.setCapability", {
      key: "backends.docker",
      enabled: true,
      approval: "allow",
    });
    const created = await c.rpc("cron.create", {
      name: "phase3-cron-source",
      cronExpr: ADDRESS,
      prompt: "run scheduled child",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const jobId = (created.result as { job: { id: string } }).job.id;

    const trigger = await c.rpc("cron.trigger", { id: jobId });
    expect((trigger.result as { executed: boolean }).executed).toBe(true);
    expect(c.events.some((event) => event.params?.event === "approval.requested")).toBe(
      false
    );
    expect(toolMessages.join("\n")).not.toContain('"spawned":true');
  });

  it("skips memory_write when its approval is denied", async () => {
    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-deny-mem",
            name: "memory_write",
            arguments: { target: "curated", heading: "Denied", content: "no note" },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
      approvalTimeoutMs: 2000,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "memory.autoPersist",
      enabled: true,
      approval: "ask",
    });
    const promptPromise = c.rpc("agent.prompt", {
      sessionId: "phase3-deny-mem",
      prompt: "write memory",
    });
    await answerNextApproval(c, new Set<string>(), "memory_write", false);
    const res = await promptPromise;
    expect((res.result as { blockedTools: unknown[] }).blockedTools).toHaveLength(1);
    expect(fs.existsSync(path.join(workspace, "MEMORY.md"))).toBe(false);
    expect(toolMessages.join("\n")).toContain("APPROVAL_REQUIRED");
  });

  it("returns failures for invalid Phase 3 tool arguments without side effects", async () => {
    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-fail-sub",
            name: "subagent_spawn",
            arguments: { task: "needs docker", backendKind: "docker" },
          },
          {
            id: "tc-fail-mem",
            name: "memory_write",
            arguments: { target: "archive", heading: "Bad", content: "bad note" },
          },
          {
            id: "tc-fail-skill",
            name: "skill_write",
            arguments: { name: "Bad Name", description: "Bad", body: "# Bad" },
          },
          {
            id: "tc-fail-cron-c",
            name: "cron_create",
            arguments: { name: "bad-cron", cronExpr: "not a cron", prompt: "run" },
          },
          {
            id: "tc-fail-cron-d",
            name: "cron_delete",
            arguments: { id: "cron_missing" },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
    });
    const c = await connect();
    for (const key of [
      "subagents.spawn",
      "memory.autoPersist",
      "skills.selfModify",
      "scheduler.cronWrite",
    ]) {
      await c.rpc("settings.setCapability", {
        key,
        enabled: true,
        approval: "allow",
      });
    }
    const res = await c.rpc("agent.prompt", {
      sessionId: "phase3-fail",
      prompt: "run invalid arguments",
    });
    const blocked = (res.result as { blockedTools: Array<{ toolName: string; code: string }> })
      .blockedTools;
    expect(blocked.map((item) => item.toolName).sort()).toEqual([
      "cron_create",
      "memory_write",
      "skill_write",
    ]);
    expect(blocked.every((item) => item.code === "VERIFY_EXHAUSTED")).toBe(true);
    const output = toolMessages.join("\n");
    expect(output).toContain("backends.docker");
    expect(output).toContain("Argument 'target' must be 'curated' or 'daily'.");
    expect(output).toContain("Must be lowercase alphanumeric with hyphens");
    expect(output).toContain("five-field cron expression");
    expect(output).toContain('"deleted":false');
    expect(output).toContain("Unknown job");
    expect(fs.existsSync(path.join(workspace, "MEMORY.md"))).toBe(false);
    expect(
      fs.existsSync(path.join(workspace, "skills", "Bad Name"))
    ).toBe(false);
    expect(fs.existsSync(path.join(workspace, "subagents"))).toBe(false);
    const list = await c.rpc("cron.list");
    expect((list.result as { jobs: unknown[] }).jobs).toHaveLength(0);

    const audit = await c.rpc("audit.tail", { limit: 100 });
    const events = (
      audit.result as { events: Array<{ sessionId: string; toolName: string; outcome: string }> }
    ).events;
    for (const toolName of [
      "subagent_spawn",
      "memory_write",
      "skill_write",
      "cron_create",
      "cron_delete",
    ]) {
      expect(
        events.some(
          (e) =>
            e.sessionId === "phase3-fail" &&
            e.toolName === toolName &&
            e.outcome === "allow"
        )
      ).toBe(true);
    }
  });
});

interface AuditEventShape {
  sessionId: string;
  agentId: string;
  toolName: string;
  hookId: string;
  outcome: string;
  code?: string;
  reason?: string;
}

async function tailAudit(
  client: TestClient,
  limit = 50
): Promise<AuditEventShape[]> {
  const tail = await client.rpc("audit.tail", { limit });
  return (tail.result as { events: AuditEventShape[] }).events;
}

function settingsChangedEvents(events: AuditEventShape[]): AuditEventShape[] {
  return events.filter((event) => event.code === "SETTINGS_CHANGED");
}

describe("settings audit logging", () => {
  it("records SETTINGS_CHANGED with a before/after digest when a capability is toggled", async () => {
    const c = await connect();
    const enable = await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });
    expect(enable.error).toBeUndefined();

    const enabledEvents = settingsChangedEvents(await tailAudit(c));
    expect(enabledEvents).toHaveLength(1);
    expect(enabledEvents[0].toolName).toBe("settings.setCapability");
    expect(enabledEvents[0].hookId).toBe("settings");
    expect(enabledEvents[0].outcome).toBe("allow");
    expect(enabledEvents[0].reason).toContain("shell.localExec enabled false -> true");
    expect(enabledEvents[0].reason).toContain("shell.localExec approval ask -> allow");
    expect(enabledEvents[0].reason).toContain("beforeSha256");
    expect(enabledEvents[0].reason).toContain("afterSha256");
    expect(enabledEvents[0].reason).toContain('"enabled":false');
    expect(enabledEvents[0].reason).toContain('"enabled":true');

    await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      approval: "ask",
    });
    await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: false,
    });

    const allChanges = settingsChangedEvents(await tailAudit(c, 20));
    expect(allChanges).toHaveLength(3);
    expect(allChanges[0].reason).toContain("shell.localExec enabled true -> false");
    expect(allChanges[1].reason).toContain("shell.localExec approval allow -> ask");

    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("records SETTINGS_CHANGED for allowlist, Regulatory Mode, and blocked-path updates", async () => {
    const c = await connect();
    const update = await c.rpc("settings.update", {
      network: { allowlist: ["docs.example.test"] },
      regulatory: { enabled: true },
      blockedPathPatterns: [".gateway-token", "secrets.txt"],
    });
    expect(update.error).toBeUndefined();

    const events = settingsChangedEvents(await tailAudit(c));
    expect(events).toHaveLength(1);
    expect(events[0].toolName).toBe("settings.update");
    expect(events[0].reason).toContain("network.allowlist");
    expect(events[0].reason).toContain("Regulatory Mode off -> on");
    expect(events[0].reason).toContain("blockedPathPatterns");
    expect(events[0].reason).toContain("docs.example.test");
    expect(events[0].reason).toContain("secrets.txt");
    expect(events[0].reason).toContain("beforeSha256");
    expect(events[0].reason).toContain("afterSha256");

    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("keeps verifyChain intact across interleaved tool calls and settings changes", async () => {
    const c = await connect();
    await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args: { command: "ls" },
    });
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("policy.testToolCall", {
      toolName: "fs_read",
      requiredCapability: "filesystem.readWorkspace",
      args: { path: "notes.txt" },
    });
    await c.rpc("settings.update", {
      regulatory: { enabled: true },
    });
    await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args: { command: "ls" },
    });

    const events = await tailAudit(c, 50);
    expect(settingsChangedEvents(events).length).toBeGreaterThanOrEqual(2);
    expect(events.some((event) => event.code === "CAPABILITY_DISABLED")).toBe(true);
    expect(events.some((event) => event.outcome === "allow" && event.toolName === "fs_read")).toBe(
      true
    );

    const verify = await c.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
    expect((verify.result as { count: number }).count).toBeGreaterThanOrEqual(5);
  });

  it("redacts secrets and tokens from SETTINGS_CHANGED audit reasons", async () => {
    const c = await connect();
    const githubToken = "ghp_abcdefghijklmnopqrstuvwxyz1234";
    const update = await c.rpc("settings.update", {
      network: { allowlist: [`cdn.example.test/${githubToken}`] },
      blockedPathPatterns: [".gateway-token", TOKEN],
      regulatory: {
        validatedSources: [
          {
            id: "SRC-101",
            title: "Fixture source",
            uri: `https://sources.example.test/?token=${TOKEN}`,
            approvedBy: "operator",
            approvedAt: "2026-12-21T00:00:00.000Z",
          },
        ],
      },
    });
    expect(update.error).toBeUndefined();

    const events = await tailAudit(c, 20);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(githubToken);
    expect(serialized).not.toContain(TOKEN);
    const changed = settingsChangedEvents(events);
    expect(changed).toHaveLength(1);
    expect(changed[0].reason).toContain("[REDACTED]");
  });

  it("does not emit SETTINGS_CHANGED for no-op or rejected settings requests", async () => {
    const c = await connect();

    const unknown = await c.rpc("settings.setCapability", {
      key: "not.real",
      enabled: true,
    });
    expect(unknown.error?.code).toBe(-32602);

    const badApproval = await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      approval: "always",
    });
    expect(badApproval.error?.code).toBe(-32602);

    const emptyPatch = await c.rpc("settings.update", {});
    expect(emptyPatch.error?.code).toBe(-32602);

    const invalidUpdate = await c.rpc("settings.update", {
      regulatory: { enabled: "yes" },
    });
    expect(invalidUpdate.error?.code).toBe(-32602);

    const noopCapability = await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: false,
    });
    expect(noopCapability.error).toBeUndefined();

    const noopUpdate = await c.rpc("settings.update", {
      regulatory: { enabled: false },
      network: { allowlist: [] },
    });
    expect(noopUpdate.error).toBeUndefined();

    expect(settingsChangedEvents(await tailAudit(c, 20))).toHaveLength(0);
    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });
});

const SPOOFED_ORIGINS = ["cron", "acp", "verifier", "defender:1"] as const;

describe("server-stamped caller origin and websocket payload cap", () => {
  const mockProvider = (content: string): LlmProvider => ({
    id: "mock",
    complete: async () => ({ content, toolCalls: [] }),
  });

  async function enableReadAllow(c: TestClient): Promise<void> {
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
  }

  it("ignores spoofed agentId on policy.testToolCall and stamps operator", async () => {
    const c = await connect();
    for (const spoof of SPOOFED_ORIGINS) {
      const res = await c.rpc("policy.testToolCall", {
        toolName: "shell_exec",
        requiredCapability: "shell.localExec",
        args: { command: "ls" },
        agentId: spoof,
        sessionId: `spoof-test-${spoof}`,
      });
      expect(res.error).toBeUndefined();
    }

    const events = await tailAudit(c, 50);
    const spoofEvents = events.filter((event) =>
      event.sessionId.startsWith("spoof-test-")
    );
    expect(spoofEvents.length).toBeGreaterThanOrEqual(SPOOFED_ORIGINS.length);
    expect(spoofEvents.every((event) => event.agentId === "operator")).toBe(true);
    expect(spoofEvents.some((event) => SPOOFED_ORIGINS.includes(event.agentId as (typeof SPOOFED_ORIGINS)[number]))).toBe(
      false
    );

    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("ignores spoofed agentId on agent.prompt and stamps operator", async () => {
    fs.writeFileSync(path.join(workspace, "origin.txt"), "stamped\n");
    const toolMessages: string[] = [];
    await restart({
      provider: repeatingToolProvider(
        [{ id: "tc-origin", name: "fs_read", arguments: { path: "origin.txt" } }],
        toolMessages
      ),
      model: "mock-model",
    });
    const c = await connect();
    await enableReadAllow(c);

    for (const spoof of SPOOFED_ORIGINS) {
      const res = await c.rpc("agent.prompt", {
        sessionId: `prompt-spoof-${spoof}`,
        prompt: "read origin",
        agentId: spoof,
      });
      expect(res.error).toBeUndefined();
      expect((res.result as { output: string }).output).toBe("phase3 complete");
    }

    const events = await tailAudit(c, 100);
    for (const spoof of SPOOFED_ORIGINS) {
      const sessionEvents = events.filter(
        (event) => event.sessionId === `prompt-spoof-${spoof}`
      );
      expect(sessionEvents.length).toBeGreaterThan(0);
      expect(
        sessionEvents.every(
          (event) => event.agentId === "operator" || event.agentId === "primary"
        )
      ).toBe(true);
      expect(
        sessionEvents.some((event) =>
          SPOOFED_ORIGINS.includes(event.agentId as (typeof SPOOFED_ORIGINS)[number])
        )
      ).toBe(false);
    }

    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("stamps cron on scheduled job turns", async () => {
    fs.writeFileSync(path.join(workspace, "cron-origin.txt"), "cron\n");
    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-cron-origin",
            name: "fs_read",
            arguments: { path: "cron-origin.txt" },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
    });
    const c = await connect();
    await enableReadAllow(c);
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });

    const created = await c.rpc("cron.create", {
      name: "origin-cron",
      cronExpr: "0 0 1 1 *",
      prompt: "read cron origin",
      regulatoryMode: false,
      targetChannel: "web",
    });
    const jobId = (created.result as { job: { id: string } }).job.id;
    const trigger = await c.rpc("cron.trigger", { id: jobId });
    expect((trigger.result as { executed: boolean }).executed).toBe(true);

    const events = await tailAudit(c, 100);
    const cronEvents = events.filter(
      (event) => event.sessionId === `cron_${jobId}`
    );
    expect(cronEvents.length).toBeGreaterThan(0);
    expect(cronEvents.every((event) => event.agentId === "cron")).toBe(true);

    const verify = await c.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("stamps acp on ACP connections and ignores RPC agentId overrides", async () => {
    fs.writeFileSync(path.join(workspace, "acp-origin.txt"), "acp\n");
    const toolMessages: string[] = [];
    await restart({
      provider: repeatingToolProvider(
        [
          {
            id: "tc-acp-origin",
            name: "fs_read",
            arguments: { path: "acp-origin.txt" },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
    });
    const operator = await connect();
    await enableReadAllow(operator);

    const acp = await connect(TOKEN, { protocols: "vanta.acp" });
    const prompt = await acp.rpc("agent.prompt", {
      sessionId: "acp-origin-session",
      prompt: "read acp origin",
      agentId: "cron",
    });
    expect(prompt.error).toBeUndefined();

    const testCall = await acp.rpc("policy.testToolCall", {
      toolName: "fs_read",
      requiredCapability: "filesystem.readWorkspace",
      args: { path: "acp-origin.txt" },
      agentId: "verifier",
      sessionId: "acp-origin-session",
    });
    expect(testCall.error).toBeUndefined();

    const events = await tailAudit(operator, 100);
    const acpEvents = events.filter(
      (event) => event.sessionId === "acp-origin-session"
    );
    expect(acpEvents.length).toBeGreaterThan(0);
    expect(
      acpEvents.every((event) => event.agentId === "acp" || event.agentId === "primary")
    ).toBe(true);
    expect(acpEvents.some((event) => event.agentId === "verifier")).toBe(false);

    const headerAcp = await connect(TOKEN, {
      headers: { "X-Vanta-Caller": "acp" },
    });
    const headerCall = await headerAcp.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      agentId: "operator",
      sessionId: "acp-header-session",
    });
    expect(headerCall.error).toBeUndefined();
    const headerEvents = (await tailAudit(operator, 100)).filter(
      (event) => event.sessionId === "acp-header-session"
    );
    expect(headerEvents.length).toBeGreaterThan(0);
    expect(headerEvents.every((event) => event.agentId === "acp")).toBe(true);

    const verify = await operator.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("does not let an operator connection claim cron, acp, or verifier via handshake fields", async () => {
    const c = await connect(TOKEN, {
      headers: { "X-Vanta-Caller": "cron" },
    });
    await c.rpc("policy.testToolCall", {
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      agentId: "cron",
      sessionId: "handshake-spoof",
    });
    const events = (await tailAudit(c, 20)).filter(
      (event) => event.sessionId === "handshake-spoof"
    );
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.agentId === "operator")).toBe(true);
  });

  it("rejects websocket messages that exceed maxPayload", async () => {
    await restart({ maxPayload: 256, provider: mockProvider("ok") });
    const c = await connect();
    const oversized = "x".repeat(512);
    const closed = c.closed;
    c.sendRaw(oversized);
    const result = await Promise.race([
      closed,
      new Promise<{ code: number; reason: string }>((_, reject) =>
        setTimeout(() => reject(new Error("timed out waiting for close")), 2000)
      ),
    ]);
    expect(result.code).toBe(1009);

    const stillOpen = await connect();
    const ping = await stillOpen.rpc("ping");
    expect((ping.result as { pong: boolean }).pong).toBe(true);
  });
});

describe("web_fetch SSRF and streaming protections", () => {
  async function runWebFetch(
    url: string,
    extra: StartExtra = {},
    allowlist?: string[]
  ): Promise<string> {
    const toolMessages: string[] = [];
    await restart({
      provider: oneRoundProvider(
        [{ id: "tc-web-fetch", name: "web_fetch", arguments: { url } }],
        toolMessages
      ),
      model: "mock-model",
      ...extra,
    });
    const c = await connect();
    if (allowlist) {
      await c.rpc("settings.update", { network: { allowlist } });
    }
    await c.rpc("settings.setCapability", {
      key: "network.outboundHttp",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("agent.prompt", {
      sessionId: "web-fetch-ssrf",
      prompt: "fetch the url",
    });
    return toolMessages[0] ?? "";
  }

  it.each([
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
  ])("blocks literal private URL %s by default", async (url) => {
    const output = await runWebFetch(url, {
      webFetch: {
        fetch: async () => {
          throw new Error("fetch should not run for blocked literals");
        },
      },
    });
    expect(output).toContain("blocked private or special-use address");
  });

  it("blocks DNS resolution that returns a private address", async () => {
    const output = await runWebFetch("https://internal.example/", {
      webFetch: {
        lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        fetch: async () => {
          throw new Error("fetch should not run after blocked DNS");
        },
      },
    });
    expect(output).toContain("blocked private or special-use address");
  });

  it("blocks DNS resolution when one of several records is private", async () => {
    const output = await runWebFetch("https://mixed.example/", {
      webFetch: {
        lookup: async () => [
          { address: "8.8.8.8", family: 4 },
          { address: "10.1.2.3", family: 4 },
        ],
        fetch: async () => {
          throw new Error("fetch should not run after mixed DNS");
        },
      },
    });
    expect(output).toContain("blocked private or special-use address");
  });

  it("blocks redirects from an allowlisted public host to a disallowed host", async () => {
    const output = await runWebFetch(
      "https://allowed.example/start",
      {
        webFetch: {
          lookup: async (hostname) => {
            if (hostname === "allowed.example" || hostname === "other.example") {
              return [{ address: "8.8.8.8", family: 4 }];
            }
            throw new Error(`unexpected lookup ${hostname}`);
          },
          fetch: async (input) => {
            const target = String(input);
            if (target.startsWith("https://allowed.example/")) {
              return new Response("redirect", {
                status: 302,
                headers: { location: "https://other.example/secret" },
              });
            }
            throw new Error(`unexpected fetch ${target}`);
          },
        },
      },
      ["allowed.example"]
    );
    expect(output).toContain("not in the outbound domain allowlist");
  });

  it("blocks redirects from an allowlisted public host to a loopback IP", async () => {
    const output = await runWebFetch(
      "https://allowed.example/start",
      {
        webFetch: {
          lookup: async (hostname) => {
            if (hostname === "allowed.example") {
              return [{ address: "8.8.8.8", family: 4 }];
            }
            throw new Error(`unexpected lookup ${hostname}`);
          },
          fetch: async (input) => {
            const target = String(input);
            if (target.startsWith("https://allowed.example/")) {
              return new Response("redirect", {
                status: 302,
                headers: { location: "http://127.0.0.1/" },
              });
            }
            throw new Error(`unexpected fetch ${target}`);
          },
        },
      },
      ["allowed.example", "127.0.0.1"]
    );
    expect(output).toContain("blocked private or special-use address");
  });

  it("enforces the redirect hop limit", async () => {
    let hops = 0;
    const output = await runWebFetch("https://allowed.example/loop", {
      webFetch: {
        lookup: async () => [{ address: "8.8.8.8", family: 4 }],
        maxRedirects: 5,
        fetch: async () => {
          hops += 1;
          return new Response("redirect", {
            status: 302,
            headers: { location: `https://allowed.example/loop?n=${hops}` },
          });
        },
      },
    });
    expect(output).toContain("Redirect limit exceeded");
    expect(hops).toBe(6);
  });

  it("stops reading a streamed body once the byte cap is reached", async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new TextEncoder().encode("0123456789abcdef"));
        if (pulls >= 12) controller.close();
      },
    });
    const output = await runWebFetch("https://example.com/large", {
      webFetch: {
        lookup: async () => [{ address: "8.8.8.8", family: 4 }],
        maxBytes: 32,
        fetch: async () =>
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/plain" },
          }),
      },
    });
    const parsed = JSON.parse(output) as { truncated: boolean; body: string };
    expect(parsed.truncated).toBe(true);
    expect(parsed.body).toHaveLength(32);
    expect(pulls).toBeLessThan(12);
  });

  it.each(["file:///etc/passwd", "ftp://example.com/file"])(
    "blocks non-http(s) scheme %s",
    async (url) => {
      const output = await runWebFetch(url);
      expect(output).toContain("Only http and https URLs are supported");
      expect(output).toContain("VERIFY_EXHAUSTED");
    }
  );
});

describe("snapshot store and protected control paths", () => {
  it("records fs_write snapshots and blocks model reads of snapshots and evidence", async () => {
    const toolMessages: string[] = [];
    fs.writeFileSync(path.join(workspace, "notes.txt"), "before");
    await restart({
      provider: oneRoundProvider(
        [
          {
            id: "tc-write",
            name: "fs_write",
            arguments: { path: "notes.txt", content: "after" },
          },
          {
            id: "tc-read-snap",
            name: "fs_read",
            arguments: { path: "snapshots/index.json" },
          },
          {
            id: "tc-read-ev",
            name: "fs_read",
            arguments: { path: "evidence/missing.json" },
          },
        ],
        toolMessages
      ),
      model: "mock-model",
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("agent.prompt", {
      sessionId: "snap-protect",
      prompt: "write and probe protected paths",
    });

    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("after");
    const listed = await c.rpc("snapshot.list");
    const snapshots = (
      listed.result as { snapshots: Array<{ id: string; path: string; toolName: string }> }
    ).snapshots;
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots[0]?.path).toBe("notes.txt");
    expect(snapshots[0]?.toolName).toBe("fs_write");

    const snapFile = snapshots[0]!;
    const blobDir = path.join(workspace, "snapshots");
    const blob = fs
      .readdirSync(blobDir)
      .find((name) => /^[a-f0-9]{64}$/.test(name));
    expect(blob).toBeTruthy();
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(blobDir, blob!)).mode & 0o777).toBe(0o600);
    }

    const output = toolMessages.join("\n");
    expect(output).toMatch(/protected control path|SENSITIVE_FILE_BLOCKED|sensitive credential path/i);
    expect(output).not.toContain("before");

    const restored = await c.rpc("snapshot.restore", { snapshotId: snapFile.id });
    expect(restored.result).toMatchObject({ restored: true, path: "notes.txt" });
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("before");
  });
});

describe("Gateway subagent kill switch", () => {
  it("lists and kills subagents over RPC and broadcasts lifecycle events", async () => {
    const calls: string[][] = [];
    let running = false;
    await restart({
      subagentOptions: {
        docker: {
          runner: async (args) => {
            calls.push([...args]);
            if (args[0] === "run") {
              running = true;
              return { exitCode: 0, stdout: "cid-gw\n", stderr: "" };
            }
            if (args[0] === "inspect") {
              return running
                ? { exitCode: 0, stdout: "true\n", stderr: "" }
                : { exitCode: 1, stdout: "", stderr: "No such container" };
            }
            if (args[0] === "kill" || args[0] === "rm" || args[0] === "stop") {
              running = false;
              return { exitCode: 0, stdout: "", stderr: "" };
            }
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
        runner: async (ctx) => {
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) {
              resolve();
              return;
            }
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { summary: "cancelled", findings: [] };
        },
      },
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "backends.docker",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });

    const spawned = await c.rpc("subagent.spawn", {
      task: "watch the workspace",
      role: "defender",
      wait: false,
    });
    expect(spawned.error).toBeUndefined();
    const subagent = (spawned.result as { subagent: { id: string; status: string; role: string } })
      .subagent;
    expect(subagent.role).toBe("defender");
    expect(subagent.status).toBe("running");

    await waitForEvent(c, "subagent.spawned");

    const listed = await c.rpc("subagent.list");
    const rows = (listed.result as { subagents: Array<{ id: string }> }).subagents;
    expect(rows.some((row) => row.id === subagent.id)).toBe(true);

    const killed = await c.rpc("subagent.kill", {
      subagentId: subagent.id,
      reason: "operator kill switch",
    });
    expect(killed.error).toBeUndefined();
    expect(killed.result).toMatchObject({
      killed: true,
      terminationVerified: true,
    });
    await waitForEvent(c, "subagent.killed");

    const after = await c.rpc("subagent.list");
    const killedRow = (
      after.result as { subagents: Array<{ id: string; status: string; terminationVerified?: boolean }> }
    ).subagents.find((row) => row.id === subagent.id);
    expect(killedRow?.status).toBe("killed");
    expect(killedRow?.terminationVerified).toBe(true);

    const audit = await c.rpc("audit.tail", { limit: 50 });
    const codes = (
      audit.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toContain("SUBAGENT_KILLED");
    expect(codes).toContain("SUBAGENT_TERMINATION_VERIFIED");
    expect(codes).toContain("CAPABILITY_NARROWED");
  });

  it("runs a defender analysis turn and audits ingested findings", async () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "defender sample\n");
    let step = 0;
    const provider: LlmProvider = {
      id: "defender-mock",
      async complete() {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            toolCalls: [{ id: "d1", name: "fs_read", arguments: { path: "notes.txt" } }],
          };
        }
        return {
          content: JSON.stringify({
            summary: "Workspace inspection complete.",
            findings: [
              {
                severity: "low",
                title: "Readable note",
                detail: "notes.txt can be read",
                path: "notes.txt",
              },
            ],
          }),
          toolCalls: [],
        };
      },
    };

    await restart({
      provider,
      model: "mock-model",
      subagentOptions: {
        docker: {
          runner: async (args) => {
            if (args[0] === "run") return { exitCode: 0, stdout: "cid-def\n", stderr: "" };
            if (args[0] === "inspect") return { exitCode: 1, stdout: "", stderr: "gone" };
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
      },
    });
    const c = await connect();
    for (const key of ["subagents.spawn", "backends.docker", "filesystem.readWorkspace"] as const) {
      await c.rpc("settings.setCapability", {
        key,
        enabled: true,
        approval: "allow",
      });
    }

    const spawned = await c.rpc("subagent.spawn", {
      task: "inspect notes",
      role: "defender",
    });
    expect(spawned.error).toBeUndefined();
    const result = spawned.result as {
      spawned: boolean;
      report?: { findings: Array<{ title: string }> };
    };
    expect(result.spawned).toBe(true);
    expect(result.report?.findings[0]?.title).toBe("Readable note");

    const audit = await c.rpc("audit.tail", { limit: 80 });
    const codes = (
      audit.result as { events: Array<{ code?: string; evidenceSha256?: string }> }
    ).events;
    const finding = codes.find((event) => event.code === "DEFENDER_FINDING");
    expect(finding).toBeTruthy();
    expect(finding?.evidenceSha256).toHaveLength(64);
  });
});

function sqliteExec(dbPath: string, sql: string): void {
  execFileSync(
    "python3",
    [
      "-c",
      "import sqlite3,sys; con=sqlite3.connect(sys.argv[1]); con.execute(sys.argv[2]); con.commit(); con.close()",
      dbPath,
      sql,
    ],
    { stdio: "pipe" }
  );
}

describe("gateway integrity lockdown", () => {
  const mockProvider = (content: string): LlmProvider => ({
    id: "mock",
    complete: async () => ({ content, toolCalls: [] }),
  });

  it("reports a healthy integrity.status and integrity.check on a fresh workspace", async () => {
    const c = await connect();
    const status = await c.rpc("integrity.status");
    expect(status.error).toBeUndefined();
    expect(status.result).toMatchObject({
      ok: true,
      auditChainValid: true,
      sourcesValid: true,
      brokenAtId: null,
      badSourceIds: [],
    });
    expect((status.result as { lockdown: { active: boolean } }).lockdown.active).toBe(
      false
    );

    const checked = await c.rpc("integrity.check");
    expect(checked.result).toMatchObject({ ok: true, auditChainValid: true });

    const health = await c.rpc("health");
    expect(health.result).toMatchObject({ ok: true, status: "ok" });
  });

  it("enters lockdown when the audit chain is tampered and refuses mutating RPCs", async () => {
    await restart({
      provider: mockProvider("should not run"),
      model: "mock-model",
      integrityCheckIntervalMs: 0,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });

    sqliteExec(
      path.join(workspace, "vanta.db"),
      "UPDATE audit_events SET reason = 'tampered' WHERE id = 1"
    );

    const checked = await c.rpc("integrity.check");
    expect(checked.error).toBeUndefined();
    const result = checked.result as {
      ok: boolean;
      auditChainValid: boolean;
      brokenAtId: number | null;
      lockdown: { active: boolean; reason: string; auditBrokenAtId?: number };
    };
    expect(result.ok).toBe(false);
    expect(result.auditChainValid).toBe(false);
    expect(result.brokenAtId).toBe(1);
    expect(result.lockdown.active).toBe(true);
    expect(result.lockdown.auditBrokenAtId).toBe(1);

    await waitForEvent(c, "integrity.lockdown");

    const prompt = await c.rpc("agent.prompt", { prompt: "hello" });
    expect(prompt.error?.message).toContain("INTEGRITY_LOCKDOWN");
    const chat = await c.rpc("chat.send", { prompt: "hello" });
    expect(chat.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const mutate = await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
    });
    expect(mutate.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const ingest = await c.rpc("sources.ingest", {
      title: "Blocked",
      text: "Should not ingest during lockdown.",
    });
    expect(ingest.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const auditQuery = await c.rpc("audit.query", { limit: 20 });
    expect(auditQuery.error).toBeUndefined();
    const codes = (
      auditQuery.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toContain("INTEGRITY_LOCKDOWN");

    const verify = await c.rpc("audit.verify");
    expect(verify.error).toBeUndefined();
    expect((verify.result as { ok: boolean }).ok).toBe(false);

    const snaps = await c.rpc("snapshot.list");
    expect(snaps.error).toBeUndefined();
    const kids = await c.rpc("subagent.list");
    expect(kids.error).toBeUndefined();
    const health = await c.rpc("health");
    expect(health.result).toMatchObject({ ok: false, status: "integrity_lockdown" });
    const status = await c.rpc("integrity.status");
    expect((status.result as { ok: boolean }).ok).toBe(false);
  });

  it("enters lockdown when a validated source is tampered", async () => {
    await restart({ integrityCheckIntervalMs: 0 });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    const ingested = await c.rpc("sources.ingest", {
      id: "SRC-101",
      title: "Access Policy",
      text: "Privileged access requires dual control.",
    });
    expect(ingested.error).toBeUndefined();

    sqliteExec(
      path.join(workspace, "sources.db"),
      "UPDATE sources SET hashed_content = 'tampered-source' WHERE id = 'SRC-101'"
    );

    const checked = await c.rpc("integrity.check");
    const result = checked.result as {
      ok: boolean;
      sourcesValid: boolean;
      badSourceIds: string[];
      lockdown: { active: boolean; badSourceIds?: string[] };
    };
    expect(result.ok).toBe(false);
    expect(result.sourcesValid).toBe(false);
    expect(result.badSourceIds).toContain("SRC-101");
    expect(result.lockdown.active).toBe(true);
    expect(result.lockdown.badSourceIds).toContain("SRC-101");

    const prompt = await c.rpc("agent.prompt", { prompt: "cite the policy" });
    expect(prompt.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const listed = await c.rpc("sources.list");
    expect(listed.error).toBeUndefined();
  });

  it("refuses snapshot.restore on a broken chain with ROLLBACK_REFUSED_INTEGRITY", async () => {
    await restart({
      provider: mockProvider("wrote"),
      model: "mock-model",
      integrityCheckIntervalMs: 0,
    });
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    fs.writeFileSync(path.join(workspace, "notes.txt"), "before");

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const store = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
    const snapshot = store.takeSnapshot({
      path: "notes.txt",
      beforeContent: "before",
      afterContent: "after",
      sessionId: "gateway",
      agentId: "operator",
      toolName: "fs_write",
    });
    fs.writeFileSync(path.join(workspace, "notes.txt"), "after");
    audit.close();

    sqliteExec(
      path.join(workspace, "vanta.db"),
      "UPDATE audit_events SET reason = 'tampered' WHERE id = 1"
    );
    await c.rpc("integrity.check");

    const restored = await c.rpc("snapshot.restore", { snapshotId: snapshot.id });
    expect(restored.error).toBeUndefined();
    expect(restored.result).toMatchObject({
      restored: false,
      code: "ROLLBACK_REFUSED_INTEGRITY",
    });
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("after");
  });

  it("starts in lockdown when the chain is already broken", async () => {
    const c = await connect();
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
    });
    c.close();
    await handle.close();

    sqliteExec(
      path.join(workspace, "vanta.db"),
      "UPDATE audit_events SET reason = 'tampered-startup' WHERE id = 1"
    );

    await start({ integrityCheckIntervalMs: 0 });
    const next = await connect();
    const status = await next.rpc("integrity.status");
    expect((status.result as { ok: boolean; lockdown: { active: boolean } }).ok).toBe(
      false
    );
    expect(
      (status.result as { lockdown: { active: boolean } }).lockdown.active
    ).toBe(true);
    const prompt = await next.rpc("agent.prompt", { prompt: "hello" });
    expect(prompt.error?.message).toContain("INTEGRITY_LOCKDOWN");
  });
});
