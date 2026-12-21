import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import type { LlmProvider } from "@vanta-prime/runtime";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "vanta-test-token-approvals-0123456789";

interface RpcResponse {
  id?: number;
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

  static connect(port: number): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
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

async function waitForEvent(
  client: TestClient,
  event: string,
  timeoutMs = 2000
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = client.events.find(
      (item) => item.method === "event" && item.params?.event === event
    );
    if (found) return found.params ?? {};
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for event ${event}`);
}

function readProvider(): LlmProvider {
  let call = 0;
  return {
    id: "persist-approvals",
    async complete() {
      if (call++ === 0) {
        return {
          content: "",
          toolCalls: [
            { id: "tc-persist", name: "fs_read", arguments: { path: "notes.txt" } },
          ],
        };
      }
      return { content: "done", toolCalls: [] };
    },
  };
}

describe("persisted HITL approvals", () => {
  let workspace: string | undefined;
  let handle: GatewayHandle | undefined;
  let client: TestClient | undefined;

  afterEach(async () => {
    client?.close();
    client = undefined;
    await handle?.close();
    handle = undefined;
    if (workspace) {
      fs.rmSync(workspace, { recursive: true, force: true });
      workspace = undefined;
    }
  });

  it("persists pending approvals and expires leftovers after a simulated restart", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-approvals-"));
    fs.writeFileSync(path.join(workspace, "notes.txt"), "persist me\n");
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider: readProvider(),
      model: "persist-model",
      approvalTimeoutMs: 15_000,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);
    await client.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });

    const promptPromise = client.rpc("agent.prompt", {
      sessionId: "persist-restart",
      prompt: "read notes",
    });
    const requested = await waitForEvent(client, "approval.requested");
    const approval = requested.approval as { id: string };
    expect(approval.id).toMatch(/^apr_/);

    const listed = await client.rpc("approval.list");
    expect(
      (listed.result as { approvals: Array<{ id: string }> }).approvals.some(
        (item) => item.id === approval.id
      )
    ).toBe(true);

    const dbPath = path.join(workspace, "vanta.db");
    const before = new Database(dbPath);
    try {
      const pendingRow = before
        .prepare("SELECT * FROM approvals WHERE id = ?")
        .get(approval.id) as {
        status: string;
        tool_name: string;
        capability: string;
        args_json: string;
      };
      expect(pendingRow.status).toBe("pending");
      expect(pendingRow.tool_name).toBe("fs_read");
      expect(pendingRow.capability).toBe("filesystem.readWorkspace");
      expect(pendingRow.args_json).toContain("notes.txt");
    } finally {
      before.close();
    }

    void promptPromise.catch(() => undefined);
    client.close();
    client = undefined;
    await handle.close();
    handle = undefined;

    const crash = new Database(dbPath);
    try {
      crash
        .prepare(
          `UPDATE approvals
           SET status = 'pending', decided_at = NULL, decided_by = NULL, reason = NULL
           WHERE id = ?`
        )
        .run(approval.id);
    } finally {
      crash.close();
    }

    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
    });

    const after = new Database(dbPath);
    let expiredRow: {
      status: string;
      reason: string;
      decided_by: string;
    };
    try {
      expiredRow = after
        .prepare("SELECT status, reason, decided_by FROM approvals WHERE id = ?")
        .get(approval.id) as {
        status: string;
        reason: string;
        decided_by: string;
      };
    } finally {
      after.close();
    }
    expect(expiredRow.status).toBe("expired");
    expect(expiredRow.reason).toBe("gateway_restarted");
    expect(expiredRow.decided_by).toBe("gateway");

    const audit = new AuditLog(dbPath);
    const expiredEvents = audit
      .tail(20)
      .filter((event) => event.code === "APPROVAL_EXPIRED");
    expect(expiredEvents.length).toBeGreaterThan(0);
    expect(expiredEvents[0]?.reason).toBe("gateway_restarted");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();

    client = await TestClient.connect(handle.port);
    const live = await client.rpc("approval.list");
    expect(
      (live.result as { approvals: Array<{ id: string }> }).approvals.some(
        (item) => item.id === approval.id
      )
    ).toBe(false);
  }, 15_000);

  it("updates persisted status when an approval is granted", async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-approvals-ok-"));
    fs.writeFileSync(path.join(workspace, "notes.txt"), "persist me\n");
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider: readProvider(),
      model: "persist-model",
      approvalTimeoutMs: 15_000,
      integrityCheckIntervalMs: 0,
    });
    client = await TestClient.connect(handle.port);
    await client.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });
    const promptPromise = client.rpc("agent.prompt", {
      sessionId: "persist-approve",
      prompt: "read notes",
    });
    const requested = await waitForEvent(client, "approval.requested");
    const approval = requested.approval as { id: string };
    await client.rpc("approval.respond", { id: approval.id, approved: true });
    await promptPromise;

    const db = new Database(path.join(workspace, "vanta.db"));
    const row = db
      .prepare("SELECT status, decided_by FROM approvals WHERE id = ?")
      .get(approval.id) as { status: string; decided_by: string };
    db.close();
    expect(row.status).toBe("approved");
    expect(row.decided_by).toBe("operator");
  });
});
