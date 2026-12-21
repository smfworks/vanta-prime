import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

class TestClient {
  readonly events: Array<{ method?: string; params?: Record<string, unknown> }> = [];
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse & {
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === "event") this.events.push(msg);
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

async function waitForApproval(client: TestClient): Promise<{ id: string }> {
  const started = Date.now();
  while (Date.now() - started < 5000) {
    const event = client.events.find((item) => item.params?.event === "approval.requested");
    const approval = event?.params?.approval as { id?: string } | undefined;
    if (approval?.id) return { id: approval.id };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for approval.requested");
}

let workspace: string;
let remote: string;
let handle: GatewayHandle;
let clients: TestClient[] = [];

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-vcs-gw-"));
  remote = fs.mkdtempSync(path.join(os.tmpdir(), "vp-vcs-gw-bare-"));
  initRepo(workspace);
  git(remote, ["init", "--bare", "-b", "main"]);
  git(workspace, ["remote", "add", "origin", remote]);
  clients = [];
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    approvalTimeoutMs: 4000,
    integrityCheckIntervalMs: 0,
  });
});

afterEach(async () => {
  for (const client of clients) client.close();
  if (handle) await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
});

describe("gateway VCS RPCs", () => {
  it("creates, lists, diffs, and removes an isolated worktree", async () => {
    const client = await TestClient.connect(handle.port, TOKEN);
    clients.push(client);
    await client.rpc("settings.setCapability", {
      key: "vcs.local",
      enabled: true,
      approval: "allow",
    });

    const created = await client.rpc("vcs.worktree.create", { runId: "run_gw" });
    expect(created.error).toBeUndefined();
    const record = created.result as { path: string; branch: string };
    expect(record.branch).toBe("vanta/run-run_gw");
    fs.writeFileSync(path.join(record.path, "notes.txt"), "isolated\n");

    const listed = await client.rpc("vcs.worktree.list");
    expect((listed.result as { worktrees: unknown[] }).worktrees).toHaveLength(1);

    const diff = await client.rpc("vcs.worktree.diff", { runId: "run_gw" });
    expect(diff.error).toBeUndefined();
    expect((diff.result as { status: string }).status).toContain("notes.txt");

    const removed = await client.rpc("vcs.worktree.remove", { runId: "run_gw" });
    expect(removed.error).toBeUndefined();
    expect(fs.existsSync(record.path)).toBe(false);

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("requires diff-first approval before remote push", async () => {
    const client = await TestClient.connect(handle.port, TOKEN);
    clients.push(client);
    await client.rpc("settings.setCapability", {
      key: "vcs.local",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("settings.setCapability", {
      key: "vcs.remotePush",
      enabled: true,
      approval: "ask",
    });

    const created = await client.rpc("vcs.worktree.create", { runId: "run_push" });
    const record = created.result as { path: string };
    fs.writeFileSync(path.join(record.path, "ship.txt"), "payload\n");
    const committed = await client.rpc("vcs.worktree.commit", {
      runId: "run_push",
      message: "ship it",
    });
    expect(committed.error).toBeUndefined();

    const pending = client.rpc("vcs.remotePush", { runId: "run_push", remote: "origin" });
    const approval = await waitForApproval(client);
    const requested = client.events.find((item) => item.params?.event === "approval.requested");
    const payload = requested?.params?.approval as { diffPreview?: string; argsSha256?: string };
    expect(payload.diffPreview).toContain("unified diff");
    expect(payload.argsSha256).toMatch(/^[a-f0-9]{64}$/);
    await client.rpc("approval.respond", { id: approval.id, approved: true });
    const pushed = await pending;
    expect(pushed.error).toBeUndefined();
    expect(git(remote, ["rev-parse", "refs/heads/vanta/run-run_push"])).toMatch(/^[a-f0-9]{40,64}$/);
  });
});
