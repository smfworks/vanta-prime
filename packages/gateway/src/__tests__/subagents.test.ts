import { execFileSync } from "node:child_process";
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

async function start(provider?: LlmProvider, extra: Record<string, unknown> = {}): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: "subagent-model",
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
    ...extra,
  });
}

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(handle.port, TOKEN);
  clients.push(client);
  return client;
}

async function enable(
  client: TestClient,
  keys: Array<"subagents.spawn" | "filesystem.readWorkspace" | "filesystem.writeWorkspace" | "backends.docker" | "shell.localExec">
): Promise<void> {
  for (const key of keys) {
    await client.rpc("settings.setCapability", {
      key,
      enabled: true,
      approval: "allow",
    });
  }
}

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

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-subagents-gw-"));
  clients = [];
});

afterEach(async () => {
  for (const client of clients) client.close();
  if (handle) await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("generalized subagents", () => {
  it("spawns with a capability subset, blocks a disallowed tool, and audits completion", async () => {
    fs.writeFileSync(path.join(workspace, "notes.txt"), "subset-ok\n");
    let step = 0;
    const provider: LlmProvider = {
      id: "subagent-subset",
      async complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a bounded subagent.")) {
          if (step++ === 0) {
            return {
              content: "",
              toolCalls: [
                { id: "w1", name: "fs_write", arguments: { path: "hacked.txt", content: "nope" } },
              ],
            };
          }
          if (step === 2) {
            return {
              content: "",
              toolCalls: [{ id: "r1", name: "fs_read", arguments: { path: "notes.txt" } }],
            };
          }
          return { content: "read notes", toolCalls: [] };
        }
        return { content: "parent idle", toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await enable(client, ["filesystem.readWorkspace", "filesystem.writeWorkspace"]);
    const spawned = await client.rpc("subagent.spawn", {
      prompt: "read notes",
      role: "reader",
      parentSessionId: "sess-subset",
      allowedCapabilities: ["filesystem.readWorkspace", "shell.localExec"],
      allowedTools: ["fs_read", "fs_write", "shell_exec"],
      isolation: "in-process-restricted",
    });
    expect(spawned.error).toBeUndefined();
    const result = spawned.result as {
      spawned: boolean;
      subagent: { id: string; status: string; capabilities: string[]; allowedTools: string[] };
    };
    expect(result.spawned).toBe(true);
    expect(result.subagent.capabilities).toEqual(["filesystem.readWorkspace"]);
    expect(result.subagent.allowedTools).toEqual(["fs_read"]);
    expect(result.subagent.status).toBe("completed");
    expect(fs.existsSync(path.join(workspace, "hacked.txt"))).toBe(false);
    const audit = await client.rpc("audit.tail", { limit: 80 });
    const codes = (audit.result as { events: Array<{ code?: string }> }).events.map(
      (event) => event.code
    );
    expect(codes).toContain("SUBAGENT_SPAWNED");
    expect(codes).toContain("SUBAGENT_COMPLETED");
    const verify = await client.rpc("audit.verify");
    expect((verify.result as { ok: boolean }).ok).toBe(true);
  });

  it("kills an in-flight subagent and invokes the docker kill path", async () => {
    const dockerCalls: string[][] = [];
    let started: (() => void) | undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider: LlmProvider = {
      id: "subagent-kill",
      complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a bounded subagent.")) {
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
        }
        return Promise.resolve({ content: "idle", toolCalls: [] });
      },
    };
    await start(provider, {
      subagentOptions: {
        docker: {
          runner: async (args: string[]) => {
            dockerCalls.push(args);
            if (args[0] === "run") return { exitCode: 0, stdout: "cid-sub\n", stderr: "" };
            if (args[0] === "inspect") return { exitCode: 1, stdout: "", stderr: "gone" };
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
      },
    });
    const client = await connect();
    await enable(client, [
      "filesystem.readWorkspace",
      "backends.docker",
      "shell.localExec",
    ]);
    const spawned = await client.rpc("subagent.spawn", {
      prompt: "hang",
      role: "worker",
      parentSessionId: "sess-kill",
      allowedCapabilities: ["filesystem.readWorkspace", "shell.localExec"],
      allowedTools: ["fs_read", "shell_exec"],
      isolation: "docker",
      wait: false,
    });
    expect(spawned.error).toBeUndefined();
    const id = (spawned.result as { subagent: { id: string } }).subagent.id;
    await running;
    const killed = await client.rpc("subagent.kill", {
      subagentId: id,
      reason: "operator kill switch",
    });
    expect(killed.error).toBeUndefined();
    expect((killed.result as { killed: boolean }).killed).toBe(true);
    const status = await client.rpc("subagent.status", { subagentId: id });
    expect((status.result as { status: string }).status).toBe("killed");
    expect(dockerCalls.some((args) => args[0] === "kill" || args[0] === "stop" || args[0] === "rm")).toBe(
      true
    );

    const second = await client.rpc("subagent.spawn", {
      prompt: "hang-all",
      role: "worker",
      parentSessionId: "sess-kill-all",
      allowedCapabilities: ["filesystem.readWorkspace"],
      allowedTools: ["fs_read"],
      isolation: "in-process-restricted",
      wait: false,
    });
    const secondId = (second.result as { subagent: { id: string } }).subagent.id;
    const killedAll = await client.rpc("subagent.killAll", { reason: "operator kill switch" });
    expect(killedAll.error).toBeUndefined();
    const after = await client.rpc("subagent.status", { subagentId: secondId });
    expect((after.result as { status: string }).status).toBe("killed");
    const audit = await client.rpc("audit.tail", { limit: 80 });
    const codes = (audit.result as { events: Array<{ code?: string }> }).events.map(
      (event) => event.code
    );
    expect(codes).toContain("SUBAGENT_KILLED");
  });

  it("kills active subagents on integrity lockdown and blocks new spawns", async () => {
    let started: (() => void) | undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider: LlmProvider = {
      id: "subagent-lockdown",
      complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a bounded subagent.")) {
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
        }
        return Promise.resolve({ content: "idle", toolCalls: [] });
      },
    };
    await start(provider);
    const client = await connect();
    await enable(client, ["filesystem.readWorkspace"]);
    const spawned = await client.rpc("subagent.spawn", {
      prompt: "hang-lockdown",
      parentSessionId: "sess-lock",
      allowedCapabilities: ["filesystem.readWorkspace"],
      allowedTools: ["fs_read"],
      isolation: "in-process-restricted",
      wait: false,
    });
    const id = (spawned.result as { subagent: { id: string } }).subagent.id;
    await running;
    sqliteExec(
      path.join(workspace, "vanta.db"),
      "UPDATE audit_events SET reason = 'tampered' WHERE id = 1"
    );
    const checked = await client.rpc("integrity.check");
    expect((checked.result as { ok: boolean }).ok).toBe(false);
    const status = await client.rpc("subagent.status", { subagentId: id });
    expect((status.result as { status: string }).status).toBe("killed");
    const blocked = await client.rpc("subagent.spawn", {
      prompt: "should fail",
      allowedCapabilities: ["filesystem.readWorkspace"],
      allowedTools: ["fs_read"],
    });
    expect(blocked.error?.message ?? "").toMatch(/INTEGRITY_LOCKDOWN/);
  });

  it("marks previously running subagents killed after gateway restart and never resumes them", async () => {
    const provider: LlmProvider = {
      id: "subagent-restart",
      complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a bounded subagent.")) {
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
        return Promise.resolve({ content: "idle", toolCalls: [] });
      },
    };
    await start(provider);
    let client = await connect();
    await enable(client, ["filesystem.readWorkspace"]);
    const spawned = await client.rpc("subagent.spawn", {
      prompt: "hang-restart",
      parentSessionId: "sess-restart",
      allowedCapabilities: ["filesystem.readWorkspace"],
      allowedTools: ["fs_read"],
      isolation: "in-process-restricted",
      wait: false,
    });
    const id = (spawned.result as { subagent: { id: string } }).subagent.id;
    client.close();
    await handle.close();
    await start(provider);
    client = await connect();
    const status = await client.rpc("subagent.status", { subagentId: id });
    expect((status.result as { status: string; killReason?: string }).status).toBe("killed");
    expect((status.result as { killReason?: string }).killReason).toBe("gateway_restarted");
    const audit = await client.rpc("audit.tail", { limit: 80 });
    const codes = (audit.result as { events: Array<{ code?: string }> }).events.map(
      (event) => event.code
    );
    expect(codes).toContain("SUBAGENT_KILLED_RESTART");
  });

  it("does not expose subagent_spawn or persistent tools inside a subagent turn", async () => {
    const seenTools: string[][] = [];
    const provider: LlmProvider = {
      id: "subagent-tools",
      async complete(req) {
        const lastUser = [...req.messages].reverse().find((message) => message.role === "user");
        if (lastUser?.content.includes("You are a bounded subagent.")) {
          seenTools.push((req.tools ?? []).map((tool) => tool.name));
          return {
            content: "",
            toolCalls: [
              { id: "n1", name: "subagent_spawn", arguments: { prompt: "nested" } },
              { id: "n2", name: "persistent_finish", arguments: { summary: "nope" } },
            ],
          };
        }
        return { content: "idle", toolCalls: [] };
      },
    };
    await start(provider);
    const client = await connect();
    await enable(client, ["subagents.spawn", "filesystem.readWorkspace"]);
    const spawned = await client.rpc("subagent.spawn", {
      prompt: "try nested",
      parentSessionId: "sess-nested",
      allowedCapabilities: ["filesystem.readWorkspace", "subagents.spawn"],
      allowedTools: ["fs_read", "subagent_spawn", "persistent_finish"],
      isolation: "in-process-restricted",
    });
    expect(spawned.error).toBeUndefined();
    expect(seenTools[0] ?? []).not.toContain("subagent_spawn");
    expect(seenTools[0] ?? []).not.toContain("persistent_finish");
    const listed = await client.rpc("subagent.list");
    const rows = (listed.result as { subagents: Array<{ id: string }> }).subagents;
    expect(rows.filter((row) => row.id.startsWith("sa_")).length).toBe(1);
  });

  it("obeys deny-by-default subagents.spawn for the model tool", async () => {
    const provider: LlmProvider = {
      id: "subagent-deny",
      async complete() {
        return {
          content: "",
          toolCalls: [
            {
              id: "spawn-1",
              name: "subagent_spawn",
              arguments: {
                prompt: "should be denied",
                allowedCapabilities: ["filesystem.readWorkspace"],
                allowedTools: ["fs_read"],
              },
            },
          ],
        };
      },
    };
    await start(provider);
    const client = await connect();
    const prompted = await client.rpc("agent.prompt", {
      sessionId: "sess-deny",
      prompt: "spawn a child",
    });
    expect(prompted.error).toBeUndefined();
    const listed = await client.rpc("subagent.list");
    const rows = (listed.result as { subagents: Array<{ id: string }> }).subagents;
    expect(rows.filter((row) => row.id.startsWith("sa_"))).toHaveLength(0);
  });
});
