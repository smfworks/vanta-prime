import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACP_CALLER_HEADER, AuditLog, type AuditEventRow } from "@vanta-prime/policy";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "audit-query-token-0123456789";

interface Message {
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
  params?: { event?: string; entry?: AuditEventRow };
}

interface Page {
  events: AuditEventRow[];
  total: number;
  nextCursor: number | null;
  hasMore: boolean;
}

class TestClient {
  private nextId = 1;
  private readonly pending = new Map<number, (message: Message) => void>();
  readonly appended: AuditEventRow[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as Message;
      if (typeof message.id === "number") this.pending.get(message.id)?.(message);
      if (message.params?.event === "audit.appended") this.appended.push(message.params.entry!);
    });
  }

  static connect(port: number, headers: Record<string, string> = {}): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`, { headers });
    return new Promise((resolve, reject) => {
      const client = new TestClient(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", reject);
    });
  }

  rpc(method: string, params: Record<string, unknown> = {}): Promise<Message> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  async query(params: Record<string, unknown> = {}): Promise<Page> {
    const res = await this.rpc("audit.query", params);
    expect(res.error).toBeUndefined();
    return res.result as Page;
  }

  close(): void {
    this.ws.close();
  }
}

let workspace: string;
let gateway: GatewayHandle;
let clients: TestClient[];

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-audit-query-"));
  clients = [];
  const seed = new AuditLog(path.join(workspace, "vanta.db"));
  for (let i = 1; i <= 60; i += 1) {
    seed.append({
      sessionId: i <= 30 ? "sess_a" : "sess_b",
      agentId: "operator",
      toolName: i % 2 ? "fs_read" : "fs_write",
      hookId: "capability",
      outcome: i % 3 ? "allow" : "block",
      reason: `seed ${i}`,
    });
  }
  seed.close();
  gateway = await createGateway({
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    workspaceRoot: workspace,
    integrityCheckIntervalMs: 0,
  });
});

afterEach(async () => {
  for (const client of clients) client.close();
  await gateway.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function connect(headers?: Record<string, string>): Promise<TestClient> {
  const client = await TestClient.connect(gateway.port, headers);
  clients.push(client);
  return client;
}

const setRead = (client: TestClient, enabled: boolean) =>
  client.rpc("settings.setCapability", { key: "filesystem.readWorkspace", enabled });

describe("audit.query", () => {
  it("keeps the 1.0 behaviour when no filter is given", async () => {
    const c = await connect();
    for (const params of [{}, { limit: 7 }, { limit: "7" }, { limit: 0 }, { limit: 9999 }]) {
      const tail = (await c.rpc("audit.tail", params)).result as { events: AuditEventRow[] };
      expect(Object.keys(tail)).toEqual(["events"]);
      const page = await c.query(params);
      expect(page.events, JSON.stringify(params)).toEqual(tail.events);
      expect(page.total).toBe(60);
    }
    // Clients often send unset filters as null or an empty string.
    expect((await c.query({ search: "", outcome: null, cursor: null })).total).toBe(60);
  });

  it("combines filters on the server", async () => {
    const c = await connect();
    const page = await c.query({
      outcome: ["block"],
      toolName: "FS_WRITE",
      sessionId: "sess_b",
      agentId: "operator",
      search: "SEED",
      since: "2020-01-01T00:00:00Z",
      until: "2999-01-01T00:00:00Z",
      limit: 2,
    });
    // Even multiples of three above 30.
    expect(page).toMatchObject({ total: 5, hasMore: true, nextCursor: 54 });
    expect(page.events.map((event) => event.id)).toEqual([60, 54]);
    expect((await c.query({ until: "2020-01-01T00:00:00Z" })).total).toBe(0);
  });

  it("pages without gaps or duplicates while events arrive", async () => {
    const c = await connect();
    const seen: number[] = [];
    let cursor: number | null = null;
    let enabled = false;
    do {
      const page: Page = await c.query({ limit: 17, cursor });
      seen.push(...page.events.map((event) => event.id));
      cursor = page.nextCursor;
      enabled = !enabled;
      await setRead(c, enabled);
    } while (cursor !== null);
    expect(seen).toEqual(Array.from({ length: 60 }, (_, index) => 60 - index));
  });

  it("refuses a filter it cannot apply instead of widening the results", async () => {
    const c = await connect();
    for (const params of [
      { outcome: "denied" },
      { outcome: { a: 1 } },
      { toolName: 4 },
      { since: "not a date" },
      { cursor: "60" },
      { cursor: -1 },
    ]) {
      const res = await c.rpc("audit.query", params);
      expect(res.error?.code, JSON.stringify(params)).toBe(-32602);
    }
  });
});

describe("audit.appended", () => {
  it("sends each new row to every operator connection", async () => {
    const [actor, observer] = [await connect(), await connect()];
    await setRead(actor, true);
    await expect.poll(() => observer.appended.length).toBeGreaterThan(0);
    const newest = (await observer.query({ limit: 1 })).events[0];
    expect(observer.appended.at(-1)).toEqual(newest);
    expect(newest).toMatchObject({ id: 61, code: "SETTINGS_CHANGED" });
  });

  it("does not stream to ACP connections", async () => {
    const operator = await connect();
    const acp = await connect({ [ACP_CALLER_HEADER]: "acp" });
    await setRead(operator, true);
    await expect.poll(() => operator.appended.length).toBeGreaterThan(0);
    // A round trip proves that earlier messages have arrived.
    await acp.rpc("ping");
    expect(acp.appended).toEqual([]);
  });

  it("redacts secrets but keeps hashes intact", async () => {
    const c = await connect();
    const origin = `http://x.example/${TOKEN}`;
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/`, { headers: { Origin: origin } });
      ws.once("error", () => resolve());
      ws.once("close", () => resolve());
    });
    await expect.poll(() => c.appended.length).toBeGreaterThan(0);
    const row = c.appended.at(-1)!;
    expect(row.code).toBe("ORIGIN_REJECTED");
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(row.entryHash).toBe((await c.query({ limit: 1 })).events[0]?.entryHash);
  });
});
