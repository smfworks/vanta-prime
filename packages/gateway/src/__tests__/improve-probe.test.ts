import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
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

interface ProbeRow {
  probeId: string;
  status: string;
  baselinePassCount: number;
  candidatePassCount: number;
  regressions: number;
  error?: string;
}

let workspace: string;
let handle: GatewayHandle;
let clients: TestClient[] = [];

async function start(): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
  });
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-probe-"));
  fs.writeFileSync(path.join(workspace, "marker.txt"), "ok\n", "utf8");
  fs.writeFileSync(path.join(workspace, "notes.txt"), "live\n", "utf8");
  clients = [];
  await start();
});

afterEach(async () => {
  for (const client of clients) client.close();
  await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(handle.port, TOKEN);
  clients.push(client);
  return client;
}

async function waitForProbeStatus(
  client: TestClient,
  status: string,
  timeoutMs = 5_000
): Promise<ProbeRow> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const listed = await client.rpc("improve.probe.list");
    const probes = (listed.result as { probes: ProbeRow[] } | undefined)?.probes ?? [];
    const match = probes.find((probe) => probe.status === status);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for probe status '${status}'.`);
}

describe("gateway improve probes", () => {
  it("runs baseline vs candidate in an isolated copy and audits completion", async () => {
    const client = await connect();
    const beforeMarker = fs.readFileSync(path.join(workspace, "marker.txt"));
    const beforeNotes = fs.readFileSync(path.join(workspace, "notes.txt"));
    const ran = await client.rpc("improve.probe.run", {
      isolation: "sandbox-copy",
      fixtures: [
        {
          id: "marker-ok",
          description: "marker.txt remains ok",
          command: "grep -qx ok marker.txt",
        },
      ],
      candidatePatches: [{ path: "notes.txt", content: "candidate\n" }],
    });
    expect(ran.error).toBeUndefined();
    const probe = (ran.result as { probe: ProbeRow }).probe;
    expect(probe.probeId).toMatch(/^prb_[a-f0-9]{12}$/);
    expect(probe.status).toBe("passed");
    expect(probe.baselinePassCount).toBe(1);
    expect(probe.candidatePassCount).toBe(1);
    expect(probe.regressions).toBe(0);
    expect(fs.readFileSync(path.join(workspace, "marker.txt")).equals(beforeMarker)).toBe(true);
    expect(fs.readFileSync(path.join(workspace, "notes.txt")).equals(beforeNotes)).toBe(true);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("live\n");
    expect(fs.readFileSync(path.join(workspace, "marker.txt"), "utf8")).toBe("ok\n");

    const audit = await client.rpc("audit.tail", { limit: 80 });
    const codes = (
      audit.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toContain("IMPROVE_PROBE_STARTED");
    expect(codes).toContain("IMPROVE_PROBE_COMPLETED");

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("blocks improve.probe.run during lockdown and kills an active probe", async () => {
    const client = await connect();
    const pending = client.rpc("improve.probe.run", {
      isolation: "sandbox-copy",
      fixtures: [
        {
          id: "hang",
          description: "long fixture",
          command: "sleep 20",
        },
      ],
      candidatePatches: [],
      budget: { maxWallClockMs: 25_000, profile: "local" },
    });
    const active = await waitForProbeStatus(client, "running");

    const db = new Database(path.join(workspace, "vanta.db"));
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
    db.close();
    const checked = await client.rpc("integrity.check");
    expect((checked.result as { lockdown: { active: boolean } }).lockdown.active).toBe(true);

    const blocked = await client.rpc("improve.probe.run", {
      isolation: "sandbox-copy",
      fixtures: [
        {
          id: "noop",
          description: "should not start",
          command: "true",
        },
      ],
      candidatePatches: [],
    });
    expect(blocked.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const finished = await pending;
    const killedStatus = await client.rpc("improve.probe.status", {
      probeId: active.probeId,
    });
    const status = (killedStatus.result as { probe: ProbeRow }).probe.status;
    expect(status).toBe("killed");
    if (!finished.error) {
      expect((finished.result as { probe: ProbeRow }).probe.status).toBe("killed");
    }

    const listed = await client.rpc("improve.probe.list");
    expect(listed.error).toBeUndefined();
  }, 15_000);

  it("aborts an in-flight probe with improve.probe.kill and audits IMPROVE_PROBE_KILLED", async () => {
    const client = await connect();
    const pending = client.rpc("improve.probe.run", {
      isolation: "sandbox-copy",
      fixtures: [
        {
          id: "hang",
          description: "long fixture",
          command: "sleep 20",
        },
      ],
      candidatePatches: [],
      budget: { maxWallClockMs: 25_000, profile: "local" },
    });
    const active = await waitForProbeStatus(client, "running");
    const killed = await client.rpc("improve.probe.kill", {
      probeId: active.probeId,
      reason: "operator kill switch",
    });
    expect(killed.error).toBeUndefined();
    expect((killed.result as { probe: ProbeRow }).probe.status).toBe("killed");
    const finished = await pending;
    expect(finished.error).toBeUndefined();
    expect((finished.result as { probe: ProbeRow }).probe.status).toBe("killed");

    const audit = await client.rpc("audit.tail", { limit: 80 });
    const codes = (
      audit.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toContain("IMPROVE_PROBE_KILLED");

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  }, 15_000);
});
