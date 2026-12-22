import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  createGateway,
  DEFAULT_WS_MAX_PAYLOAD,
  type GatewayHandle,
} from "../server.js";
import {
  evaluateOrigin,
  isLoopbackOrigin,
  parseAllowedOrigins,
} from "../originAllowlist.js";
import { SessionTicketStore } from "../sessionTickets.js";

const TOKEN = "vanta-test-token-gateway-0123456789";

let workspace: string;
let handle: GatewayHandle;

async function start(
  extra: {
    allowedOrigins?: string[];
    ticketTtlMs?: number;
    maxPayload?: number;
  } = {}
): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
    ...extra,
  });
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-harden-"));
  await start();
});

afterEach(async () => {
  await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

function upgradeStatus(
  port: number,
  options: {
    query?: string;
    headers?: Record<string, string>;
  } = {}
): Promise<{ status: number; opened: boolean }> {
  const url = `ws://127.0.0.1:${port}/${options.query ?? ""}`;
  const ws = new WebSocket(url, { headers: options.headers });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("timed out waiting for websocket upgrade result"));
    }, 2000);
    ws.once("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      resolve({ status: res.statusCode ?? 0, opened: false });
      res.resume();
    });
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      resolve({ status: 101, opened: true });
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function issueTicket(
  port: number,
  token = TOKEN,
  origin?: string
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (origin) headers.Origin = origin;
  return fetch(`http://127.0.0.1:${port}/auth/ticket`, {
    method: "POST",
    headers,
  });
}

describe("origin allowlist helpers", () => {
  it("treats loopback http and https origins as allowed", () => {
    expect(isLoopbackOrigin("http://127.0.0.1:4111")).toBe(true);
    expect(isLoopbackOrigin("http://localhost:5173")).toBe(true);
    expect(isLoopbackOrigin("http://[::1]:4111")).toBe(true);
    expect(isLoopbackOrigin("https://localhost")).toBe(true);
    expect(isLoopbackOrigin("https://evil.example")).toBe(false);
    expect(evaluateOrigin(undefined, []).allowed).toBe(true);
    expect(evaluateOrigin("https://evil.example", []).allowed).toBe(false);
    expect(
      evaluateOrigin("https://console.example.test", [
        "https://console.example.test",
      ]).allowed
    ).toBe(true);
  });

  it("parses configured and environment origins", () => {
    expect(
      parseAllowedOrigins(["https://console.example.test/"], "https://ops.example.test")
    ).toEqual(["https://console.example.test", "https://ops.example.test"]);
  });
});

describe("session ticket store", () => {
  it("issues single-use tickets and rejects replay or expiry", async () => {
    const store = new SessionTicketStore(30);
    const issued = store.issue();
    expect(issued.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(store.consume(issued.ticket)).toBe(true);
    expect(store.consume(issued.ticket)).toBe(false);
    const expired = store.issue();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(store.consume(expired.ticket)).toBe(false);
    store.close();
  });
});

describe("websocket origin and ticket authentication", () => {
  it("allows CLI upgrades that omit Origin when the token is valid", async () => {
    const result = await upgradeStatus(handle.port, {
      query: `?token=${TOKEN}`,
    });
    expect(result.opened).toBe(true);
  });

  it("allows loopback browser Origins and configured Origins", async () => {
    await handle.close();
    await start({ allowedOrigins: ["https://console.example.test"] });

    const loopback = await upgradeStatus(handle.port, {
      query: `?token=${TOKEN}`,
      headers: { Origin: "http://127.0.0.1:4111" },
    });
    expect(loopback.opened).toBe(true);

    const localhost = await upgradeStatus(handle.port, {
      query: `?token=${TOKEN}`,
      headers: { Origin: "http://localhost:4111" },
    });
    expect(localhost.opened).toBe(true);

    const configured = await upgradeStatus(handle.port, {
      query: `?token=${TOKEN}`,
      headers: { Origin: "https://console.example.test" },
    });
    expect(configured.opened).toBe(true);
  });

  it("rejects a foreign Origin with HTTP 403 before the upgrade completes", async () => {
    const result = await upgradeStatus(handle.port, {
      query: `?token=${TOKEN}`,
      headers: { Origin: "https://evil.example" },
    });
    expect(result).toEqual({ status: 403, opened: false });

    const audit = new AuditLog(path.join(workspace, "vanta.db"));
    const rejected = audit.tail(10).find((event) => event.code === "ORIGIN_REJECTED");
    expect(rejected?.outcome).toBe("block");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("issues a ticket for a valid bearer token and rejects a bad token", async () => {
    const ok = await issueTicket(handle.port, TOKEN, "http://127.0.0.1:4111");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(
      "http://127.0.0.1:4111"
    );
    const body = (await ok.json()) as { ticket: string; expiresAt: string };
    expect(body.ticket).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());

    const denied = await issueTicket(handle.port, "vanta-test-token-wrong-000000");
    expect(denied.status).toBe(401);
  });

  it("rejects oversized ticket bodies and unknown agent ids", async () => {
    const oversized = await fetch(`http://127.0.0.1:${handle.port}/auth/ticket`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ pad: "x".repeat(9 * 1024) }),
    });
    expect(oversized.status).toBe(413);

    const unknown = await fetch(`http://127.0.0.1:${handle.port}/auth/ticket`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ agentId: "missing-agent" }),
    });
    expect(unknown.status).toBe(400);
  });

  it("handles CORS preflight for loopback Origins", async () => {
    const response = await fetch(`http://127.0.0.1:${handle.port}/auth/ticket`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:4111",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:4111"
    );
  });

  it("rejects ticket issuance from a foreign Origin", async () => {
    const response = await issueTicket(
      handle.port,
      TOKEN,
      "https://evil.example"
    );
    expect(response.status).toBe(403);
  });

  it("accepts a ticket once and rejects replay", async () => {
    const issued = (await (await issueTicket(handle.port)).json()) as {
      ticket: string;
    };
    const first = await upgradeStatus(handle.port, {
      query: `?ticket=${issued.ticket}`,
    });
    expect(first.opened).toBe(true);

    const replay = await upgradeStatus(handle.port, {
      query: `?ticket=${issued.ticket}`,
    });
    expect(replay).toEqual({ status: 401, opened: false });
  });

  it("accepts the x-vanta-ticket header", async () => {
    const issued = (await (await issueTicket(handle.port)).json()) as {
      ticket: string;
    };
    const result = await upgradeStatus(handle.port, {
      headers: { "x-vanta-ticket": issued.ticket },
    });
    expect(result.opened).toBe(true);
  });

  it("rejects an expired ticket", async () => {
    await handle.close();
    await start({ ticketTtlMs: 40 });
    const issued = (await (await issueTicket(handle.port)).json()) as {
      ticket: string;
    };
    await new Promise((resolve) => setTimeout(resolve, 60));
    const result = await upgradeStatus(handle.port, {
      query: `?ticket=${issued.ticket}`,
    });
    expect(result).toEqual({ status: 401, opened: false });
  });

  it("accepts Authorization Bearer authentication for non-browser clients", async () => {
    const result = await upgradeStatus(handle.port, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(result.opened).toBe(true);
  });
});

describe("websocket maxPayload", () => {
  it("keeps the default 2 MiB payload cap", () => {
    expect(DEFAULT_WS_MAX_PAYLOAD).toBe(2 * 1024 * 1024);
    expect(handle.wss.options.maxPayload).toBe(DEFAULT_WS_MAX_PAYLOAD);
  });

  it("rejects oversized websocket frames without crashing the gateway", async () => {
    await handle.close();
    await start({ maxPayload: DEFAULT_WS_MAX_PAYLOAD });
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/?token=${TOKEN}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const closed = new Promise<number>((resolve) => {
      ws.once("close", (code) => resolve(code));
    });
    ws.send("x".repeat(DEFAULT_WS_MAX_PAYLOAD + 1));
    const code = await Promise.race([
      closed,
      new Promise<number>((_, reject) =>
        setTimeout(() => reject(new Error("timed out waiting for close")), 4000)
      ),
    ]);
    expect(code).toBe(1009);

    const health = await fetch(`http://127.0.0.1:${handle.port}/health`);
    expect(health.status).toBe(200);
    const pingClient = new WebSocket(
      `ws://127.0.0.1:${handle.port}/?token=${TOKEN}`
    );
    await new Promise<void>((resolve, reject) => {
      pingClient.once("open", () => resolve());
      pingClient.once("error", reject);
    });
    const pong = await new Promise<{ result?: { pong?: boolean } }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for ping")), 2000);
      pingClient.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          method?: string;
          id?: number;
          result?: { pong?: boolean };
        };
        if (msg.method === "event") return;
        clearTimeout(timer);
        resolve(msg);
      });
      pingClient.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));
    });
    expect(pong.result?.pong).toBe(true);
    pingClient.close();
  });
});
