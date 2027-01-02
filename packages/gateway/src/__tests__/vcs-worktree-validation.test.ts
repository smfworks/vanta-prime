import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import { AuditLog } from "@vanta-prime/policy";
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
      const msg = JSON.parse(raw.toString()) as RpcResponse & {
        method?: string;
        params?: Record<string, unknown>;
      };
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

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "vcs@example.test"]);
  git(dir, ["config", "user.name", "Vanta Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "primary\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
}


let base: string;
let workspace: string;
let outside: string;
let handle: GatewayHandle | undefined;

const indexFile = () => path.join(workspace, ".vanta", "worktrees.json");
const rootDir = () => path.join(workspace, ".vanta", "worktrees");

function forgedIndex(runId: string, target: string): string {
  return JSON.stringify({
    worktrees: [
      {
        runId,
        path: target,
        branch: `vanta/run-${runId}`,
        createdAt: new Date().toISOString(),
        headSha: "a".repeat(40),
      },
    ],
  });
}

function forge(runId: string, target: string): void {
  fs.mkdirSync(path.dirname(indexFile()), { recursive: true });
  fs.writeFileSync(indexFile(), forgedIndex(runId, target));
}

function toolProvider(calls: Array<{ name: string; arguments: Record<string, unknown> }>): LlmProvider {
  let round = 0;
  return {
    id: "mock",
    async complete() {
      if (round++ === 0) {
        return {
          content: "",
          toolCalls: calls.map((call, index) => ({ id: `c${index}`, ...call })),
        };
      }
      return { content: "done", toolCalls: [] };
    },
  };
}

async function start(options: { vcs?: boolean; provider?: LlmProvider } = {}): Promise<TestClient> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    approvalTimeoutMs: 4000,
    integrityCheckIntervalMs: 0,
    provider: options.provider,
    model: options.provider ? "mock-model" : undefined,
  });
  const client = await TestClient.connect(handle.port, TOKEN);
  const keys = ["filesystem.writeWorkspace", "filesystem.deleteWorkspace"];
  if (options.vcs) keys.push("vcs.local");
  for (const key of keys) {
    await client.rpc("settings.setCapability", { key, enabled: true, approval: "allow" });
  }
  return client;
}

async function shutdown() {
  await handle!.close();
  handle = undefined;
  const audit = new AuditLog(path.join(workspace, "vanta.db"));
  try {
    expect(audit.verifyChain().ok).toBe(true);
    return audit.listAll();
  } finally {
    audit.close();
  }
}

function link(target: string, at: string): void {
  fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
}

const survived = (dir: string) => fs.existsSync(path.join(dir, "keep.txt"));

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "vp-vcs-gwval-"));
  workspace = path.join(base, "repo");
  outside = path.join(base, "outside");
  fs.mkdirSync(workspace);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "keep\n");
  initRepo(workspace);
});

afterEach(async () => {
  await handle?.close();
  handle = undefined;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("gateway worktree record validation", () => {
  for (const vcs of [false, true]) {
    it(`refuses and audits a forged outside record on close (vcs.local ${vcs ? "on" : "off"})`, async () => {
      await start({ vcs });
      forge("run_forged", outside);
      const events = await shutdown();
      expect(survived(outside)).toBe(true);
      expect(events).toContainEqual(
        expect.objectContaining({ code: "VCS_WORKTREE_RECORD_REFUSED", outcome: "block" })
      );
    });
  }

  it("refuses a forged record through the remove RPC", async () => {
    const client = await start({ vcs: true });
    forge("run_forged", outside);
    const removed = await client.rpc("vcs.worktree.remove", { runId: "run_forged" });
    expect(removed.error).toBeDefined();
    expect(survived(outside)).toBe(true);
  });

  it("blocks an agent fs_write that tries to forge the worktree index", async () => {
    const client = await start({
      provider: toolProvider([
        {
          name: "fs_write",
          arguments: { path: ".vanta/worktrees.json", content: forgedIndex("run_x", outside) },
        },
      ]),
    });
    const prompt = await client.rpc("agent.prompt", { sessionId: "s1", prompt: "write" });
    const indexWritten = fs.existsSync(indexFile());
    await shutdown();
    expect(survived(outside)).toBe(true);
    expect(indexWritten).toBe(false);
    expect((prompt.result as { blockedTools: unknown[] }).blockedTools[0]).toMatchObject({
      toolName: "fs_write",
      code: "SENSITIVE_FILE_BLOCKED",
    });
  });

  it("blocks an agent fs_delete of the worktree index", async () => {
    const client = await start({
      vcs: true,
      provider: toolProvider([
        { name: "fs_delete", arguments: { path: ".vanta/worktrees.json" } },
      ]),
    });
    const created = await client.rpc("vcs.worktree.create", { runId: "run_keep" });
    const record = created.result as { path: string };
    const prompt = await client.rpc("agent.prompt", { sessionId: "s1", prompt: "delete" });
    expect((prompt.result as { blockedTools: unknown[] }).blockedTools[0]).toMatchObject({
      toolName: "fs_delete",
      code: "SENSITIVE_FILE_BLOCKED",
    });
    expect(fs.existsSync(indexFile())).toBe(true);
    await shutdown();
    expect(fs.existsSync(record.path)).toBe(false);
  });

  it("refuses a symlinked worktree root on create and close", async () => {
    const client = await start({ vcs: true });
    const victim = path.join(outside, "run_root");
    fs.mkdirSync(victim);
    fs.writeFileSync(path.join(victim, "keep.txt"), "keep\n");
    forge("run_root", path.join(rootDir(), "run_root"));
    link(outside, rootDir());
    const created = await client.rpc("vcs.worktree.create", { runId: "run_new" });
    const events = await shutdown();
    expect(created.error).toBeDefined();
    expect(survived(victim)).toBe(true);
    expect(fs.existsSync(path.join(outside, "run_new"))).toBe(false);
    expect(events.map((event) => event.code)).toContain("VCS_WORKTREE_ROOT_REFUSED");
  });

  it("refuses a symlinked worktree target on close", async () => {
    await start({ vcs: true });
    fs.mkdirSync(rootDir(), { recursive: true });
    const target = path.join(rootDir(), "run_link");
    link(outside, target);
    forge("run_link", target);
    const events = await shutdown();
    expect(survived(outside)).toBe(true);
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(events.map((event) => event.code)).toContain("VCS_WORKTREE_RECORD_REFUSED");
  });

  it("creates and removes normal worktrees and cleans up on close", async () => {
    const client = await start({ vcs: true });
    const one = (await client.rpc("vcs.worktree.create", { runId: "run_one" })).result as {
      path: string;
      branch: string;
    };
    expect(one.path).toBe(path.join(rootDir(), "run_one"));
    expect(one.branch).toBe("vanta/run-run_one");
    const removed = await client.rpc("vcs.worktree.remove", { runId: "run_one" });
    expect(removed.error).toBeUndefined();
    expect(fs.existsSync(one.path)).toBe(false);

    const two = (await client.rpc("vcs.worktree.create", { runId: "run_two" })).result as {
      path: string;
    };
    expect(fs.existsSync(path.join(two.path, "README.md"))).toBe(true);
    const events = await shutdown();
    expect(fs.existsSync(two.path)).toBe(false);
    expect(events.filter((event) => event.code === "VCS_WORKTREE_REMOVED")).toHaveLength(2);
  });
});
