import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

const WORKFLOW = `apiVersion: vanta.workflows/v1
name: echo-pipeline
version: "1.0.0"
inputs:
  message:
    type: string
    required: true
capabilities: []
budget:
  profile: local
steps:
  - id: echo
    name: Echo message
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
    outputSchema:
      type: object
      required: [text]
      properties:
        text:
          type: string
    gate:
      checks:
        - property: output.text
          equals: "{{ inputs.message }}"
outputs:
  schema:
    type: object
    required: [text]
    properties:
      text:
        type: string
  values:
    text: "{{ steps.echo.outputs.text }}"
`;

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
let clients: TestClient[] = [];

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(handle.port, TOKEN);
  clients.push(client);
  return client;
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-wf-gw-"));
  fs.writeFileSync(path.join(workspace, "echo.vanta.yaml"), WORKFLOW);
  clients = [];
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
  });
});

afterEach(async () => {
  for (const client of clients) client.close();
  if (handle) await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("gateway workflow RPCs", () => {
  it("discovers, validates, runs, lists, and reports deterministic receipts", async () => {
    const client = await connect();
    const discovered = await client.rpc("workflows.discover");
    expect(discovered.error).toBeUndefined();
    expect(discovered.result).toMatchObject({
      workflows: [{ path: "echo.vanta.yaml", name: "echo-pipeline", valid: true }],
    });

    const invalid = await client.rpc("workflows.validate", {
      path: "echo.vanta.yaml",
      inputs: {},
    });
    expect((invalid.result as { ok: boolean }).ok).toBe(false);

    const valid = await client.rpc("workflows.validate", {
      path: "echo.vanta.yaml",
      inputs: { message: "hello" },
    });
    expect((valid.result as { ok: boolean }).ok).toBe(true);

    const first = await client.rpc("workflows.run", {
      path: "echo.vanta.yaml",
      inputs: { message: "hello" },
    });
    const second = await client.rpc("workflows.run", {
      path: "echo.vanta.yaml",
      inputs: { message: "hello" },
    });
    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    const runA = first.result as {
      runId: string;
      state: string;
      outputs: { text: string };
      outputHash: string;
      receipt: { receiptHash: string };
    };
    const runB = second.result as typeof runA;
    expect(runA.state).toBe("completed");
    expect(runA.outputs).toEqual({ text: "hello" });
    expect(runA.outputs).toEqual(runB.outputs);
    expect(runA.outputHash).toBe(runB.outputHash);
    expect(runA.receipt.receiptHash).toBe(runB.receipt.receiptHash);

    const status = await client.rpc("workflows.status", { runId: runA.runId });
    expect((status.result as { runId: string }).runId).toBe(runA.runId);

    const listed = await client.rpc("workflows.listRuns");
    expect((listed.result as { runs: unknown[] }).runs.length).toBeGreaterThanOrEqual(2);

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("WORKFLOW_RUN_START");
    expect(codes).toContain("WORKFLOW_RUN_COMPLETE");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("blocks workflows.run during integrity lockdown while discover stays available", async () => {
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });

    const dbPath = path.join(workspace, "vanta.db");
    const db = new Database(dbPath);
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
    db.close();

    const checked = await client.rpc("integrity.check");
    expect((checked.result as { lockdown: { active: boolean } }).lockdown.active).toBe(true);

    const discover = await client.rpc("workflows.discover");
    expect(discover.error).toBeUndefined();

    const blocked = await client.rpc("workflows.run", {
      path: "echo.vanta.yaml",
      inputs: { message: "hello" },
    });
    expect(blocked.error?.message).toContain("INTEGRITY_LOCKDOWN");
  });
});
