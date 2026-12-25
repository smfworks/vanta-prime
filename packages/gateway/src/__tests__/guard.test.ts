import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../approvals.js";
import {
  GUARD_PROTOCOL,
  GuardClient,
  parseGuardConfig,
  probeGuardStatus,
  publicGuardSummary,
  type GuardDecision,
} from "../guardClient.js";
import { createGateway, type GatewayHandle } from "../server.js";

const GUARD_TOKEN = "guard-secret-token-0123456789abcdef";
const GATEWAY_TOKEN = "prime-gateway-token-0123456789abcdef";

interface MockGuardServer {
  url: string;
  calls: Array<{ method: string; params: Record<string, unknown> }>;
  setNextDecision(
    decision: GuardDecision,
    via?: string,
    reason?: string
  ): void;
  setHalted(halted: boolean): void;
  setFailStatus(status: number | null): void;
  close(): Promise<void>;
}

async function startMockGuardHttp(expectedToken: string): Promise<MockGuardServer> {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let nextDecision: GuardDecision = "ALLOW_ONCE";
  let nextVia = "prompt";
  let nextReason = "approved by operator";
  let halted = false;
  let failStatus: number | null = null;
  let auditId = 1;

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: halted ? "halted" : "ok",
          protocol: GUARD_PROTOCOL,
          version: "0.1.0",
          halted,
          audit_entries: auditId,
          pending_prompts: 0,
          session_grants_count: 0,
          indicator: halted ? "halted" : "active",
        })
      );
      return;
    }

    if (req.method === "POST" && pathname === "/rpc") {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (failStatus !== null) {
        res.writeHead(failStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "injected failure" }));
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id: unknown;
          method: string;
          params?: Record<string, unknown>;
        };
        const params = body.params ?? {};
        calls.push({ method: body.method, params });

        if (body.method === "guard.approve") {
          const decision = halted ? "ABORT_TASK" : nextDecision;
          const via = halted ? "halted" : nextVia;
          const reason = halted ? "kill switch active" : nextReason;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocol: GUARD_PROTOCOL,
                request_id: String(params.request_id ?? ""),
                decision,
                reason,
                audit_id: auditId++,
                audit_hash: "a".repeat(64),
                decided_at: new Date().toISOString(),
                via,
              },
            })
          );
          return;
        }

        if (body.method === "guard.audit.outcome") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { recorded: true, audit_id: auditId++ },
            })
          );
          return;
        }

        if (body.method === "guard.status") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocol: GUARD_PROTOCOL,
                version: "0.1.0",
                halted,
                audit_entries: auditId,
                pending_prompts: 0,
                session_grants_count: 0,
                indicator: halted ? "halted" : "active",
              },
            })
          );
          return;
        }

        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: "method not found" },
          })
        );
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    calls,
    setNextDecision(decision, via = "prompt", reason = decision) {
      nextDecision = decision;
      nextVia = via;
      nextReason = reason;
    },
    setHalted(value) {
      halted = value;
    },
    setFailStatus(status) {
      failStatus = status;
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

describe("parseGuardConfig", () => {
  it("treats unset VANTA_GUARD_URL and VANTA_GUARD_SOCKET as unconfigured", () => {
    const state = parseGuardConfig(undefined, {});
    expect(state.configured).toBe(false);
    expect(publicGuardSummary(state).configured).toBe(false);
  });

  it("accepts loopback HTTP URLs with bearer token and never leaks the token", () => {
    for (const url of [
      "http://127.0.0.1:18791",
      "http://localhost:18791/",
      "http://[::1]:18791",
    ]) {
      const state = parseGuardConfig(undefined, {
        VANTA_GUARD_URL: url,
        VANTA_GUARD_TOKEN: GUARD_TOKEN,
      });
      expect(state.configured).toBe(true);
      expect(state.config).toBeTruthy();
      expect(state.error).toBeUndefined();
      const summary = publicGuardSummary(state);
      expect(JSON.stringify(summary)).not.toContain(GUARD_TOKEN);
    }
  });

  it("rejects non-loopback URLs unconditionally (fail closed)", () => {
    for (const url of [
      "http://192.168.1.50:18791",
      "https://guard.example.com:18791",
      "http://0.0.0.0:18791",
    ]) {
      const state = parseGuardConfig(undefined, {
        VANTA_GUARD_URL: url,
        VANTA_GUARD_TOKEN: GUARD_TOKEN,
      });
      expect(state.configured).toBe(true);
      expect(state.config).toBeNull();
      expect(state.error).toMatch(/loopback/i);
    }
  });

  it("rejects invalid URLs, embedded credentials, and missing tokens", () => {
    expect(
      parseGuardConfig(undefined, {
        VANTA_GUARD_URL: "not-a-url",
        VANTA_GUARD_TOKEN: GUARD_TOKEN,
      }).config
    ).toBeNull();

    expect(
      parseGuardConfig(undefined, {
        VANTA_GUARD_URL: "http://user:pass@127.0.0.1:18791",
        VANTA_GUARD_TOKEN: GUARD_TOKEN,
      }).config
    ).toBeNull();

    const noToken = parseGuardConfig(undefined, {
      VANTA_GUARD_URL: "http://127.0.0.1:18791",
    });
    expect(noToken.configured).toBe(true);
    expect(noToken.config).toBeNull();
    expect(noToken.error).toMatch(/VANTA_GUARD_TOKEN/);
  });

  it("supports VANTA_GUARD_SOCKET on Unix and rejects it on win32", () => {
    const unixState = parseGuardConfig(
      undefined,
      { VANTA_GUARD_SOCKET: "/tmp/vanta-guard.sock" },
      "linux"
    );
    expect(unixState.configured).toBe(true);
    expect(unixState.config?.socketPath).toBe("/tmp/vanta-guard.sock");

    const winState = parseGuardConfig(
      undefined,
      { VANTA_GUARD_SOCKET: "C:\\vanta-guard.sock" },
      "win32"
    );
    expect(winState.configured).toBe(true);
    expect(winState.config).toBeNull();
    expect(winState.error).toMatch(/Unix/i);
  });
});

describe("GuardClient and ApprovalBroker integration", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("handles ALLOW_ONCE, ALLOW_SESSION, DENY, and ABORT_TASK over loopback HTTP", async () => {
    const mock = await startMockGuardHttp(GUARD_TOKEN);
    cleanups.push(() => mock.close());

    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-guard-broker-"));
    cleanups.push(() => fs.rmSync(workspace, { recursive: true, force: true }));

    const client = new GuardClient({ url: mock.url, token: GUARD_TOKEN });
    const abortedTasks: Array<{ taskId: string; reason: string }> = [];
    const decisions: Array<{ decision: string; via: string }> = [];

    const broker = new ApprovalBroker({
      workspaceRoot: workspace,
      guardInterceptor: {
        configured: true,
        client,
        onDecision: (info) =>
          decisions.push({ decision: info.decision, via: info.via }),
        onAbortTask: (info) =>
          abortedTasks.push({ taskId: info.taskId, reason: info.reason }),
      },
    });

    // 1. ALLOW_ONCE
    mock.setNextDecision("ALLOW_ONCE", "prompt", "operator allowed once");
    const allowOnce = await broker.request({
      toolName: "shell_exec",
      args: { command: "echo hi" },
      summary: "Run shell command",
      riskLevel: "high",
      sessionId: "task-1",
    });
    expect(allowOnce).toBe(true);

    // 2. ALLOW_SESSION
    mock.setNextDecision("ALLOW_SESSION", "session_grant", "session grant");
    const allowSession = await broker.request({
      toolName: "shell_exec",
      args: { command: "echo hi again" },
      summary: "Run shell command again",
      riskLevel: "medium",
      sessionId: "task-1",
    });
    expect(allowSession).toBe(true);

    // 3. DENY
    mock.setNextDecision("DENY", "prompt", "operator denied");
    const denied = await broker.request({
      toolName: "fs_delete",
      args: { path: "foo.txt" },
      summary: "Delete foo.txt",
      riskLevel: "high",
      sessionId: "task-1",
    });
    expect(denied).toBe(false);

    // 4. ABORT_TASK
    mock.setNextDecision("ABORT_TASK", "prompt", "operator aborted task");
    const aborted = await broker.request({
      toolName: "desk_click",
      args: { x: 10, y: 20 },
      summary: "Click button",
      riskLevel: "high",
      sessionId: "task-abort-1",
    });
    expect(aborted).toBe(false);
    expect(abortedTasks).toEqual([
      { taskId: "task-abort-1", reason: "operator aborted task" },
    ]);

    // Give fire-and-forget outcome calls a tick to land
    await new Promise((r) => setTimeout(r, 50));
    const outcomeCalls = mock.calls.filter(
      (c) => c.method === "guard.audit.outcome"
    );
    expect(outcomeCalls.length).toBe(2);
    expect(decisions.map((d) => d.decision)).toEqual([
      "ALLOW_ONCE",
      "ALLOW_SESSION",
      "DENY",
      "ABORT_TASK",
    ]);
  });

  it("fails closed when Guard is unreachable, returns HTTP 500/401, or is misconfigured", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-guard-fc-"));
    cleanups.push(() => fs.rmSync(workspace, { recursive: true, force: true }));

    // Case A: unreachable port
    const deadServer = net.createServer();
    await new Promise<void>((resolve) =>
      deadServer.listen(0, "127.0.0.1", resolve)
    );
    const deadPort = (deadServer.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => deadServer.close(() => resolve()));

    const unreachableClient = new GuardClient({
      url: `http://127.0.0.1:${deadPort}`,
      token: GUARD_TOKEN,
      timeoutMs: 2_000,
    });
    const resUnreachable = await unreachableClient.approve({
      task_id: "task-dead",
      addon: "vanta-prime",
      tool: "shell_exec",
      risk: "high",
      summary: "Should fail closed",
    });
    expect(resUnreachable.decision).toBe("DENY");
    expect(resUnreachable.via).toBe("fail_closed");
    expect(resUnreachable.reason).not.toContain(GUARD_TOKEN);

    // Case B: wrong bearer token (401)
    const mock = await startMockGuardHttp(GUARD_TOKEN);
    cleanups.push(() => mock.close());
    const badAuthClient = new GuardClient({
      url: mock.url,
      token: "wrong-token-value-should-not-leak",
    });
    const res401 = await badAuthClient.approve({
      task_id: "task-401",
      addon: "vanta-prime",
      tool: "shell_exec",
      risk: "high",
      summary: "Wrong token",
    });
    expect(res401.decision).toBe("DENY");
    expect(res401.via).toBe("fail_closed");
    expect(res401.reason).not.toContain("wrong-token-value-should-not-leak");

    // Case C: HTTP 500
    mock.setFailStatus(500);
    const goodClient = new GuardClient({ url: mock.url, token: GUARD_TOKEN });
    const res500 = await goodClient.approve({
      task_id: "task-500",
      addon: "vanta-prime",
      tool: "shell_exec",
      risk: "high",
      summary: "Server error",
    });
    expect(res500.decision).toBe("DENY");
    expect(res500.via).toBe("fail_closed");

    // Case D: misconfigured broker (client === null) fails closed
    const misconfiguredBroker = new ApprovalBroker({
      workspaceRoot: workspace,
      guardInterceptor: {
        configured: true,
        configError: "VANTA_GUARD_URL must target a loopback address.",
        client: null,
      },
    });
    const resMisconf = await misconfiguredBroker.request({
      toolName: "shell_exec",
      args: {},
      summary: "Should deny when misconfigured",
      riskLevel: "high",
    });
    expect(resMisconf).toBe(false);
  });

  if (process.platform !== "win32") {
    it("supports Unix domain socket JSON-RPC transport", async () => {
      const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-guard-uds-"));
      const sockPath = path.join(sockDir, "guard.sock");
      cleanups.push(() => fs.rmSync(sockDir, { recursive: true, force: true }));

      const udsServer = net.createServer((conn) => {
        let buf = "";
        conn.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const idx = buf.indexOf("\n");
          if (idx >= 0) {
            const req = JSON.parse(buf.slice(0, idx)) as {
              id: unknown;
              method: string;
              params?: Record<string, unknown>;
            };
            const result =
              req.method === "guard.approve"
                ? {
                    protocol: GUARD_PROTOCOL,
                    request_id: String(req.params?.request_id ?? ""),
                    decision: "ALLOW_ONCE",
                    reason: "uds approved",
                    audit_id: 7,
                    audit_hash: "b".repeat(64),
                    decided_at: new Date().toISOString(),
                    via: "prompt",
                  }
                : {
                    protocol: GUARD_PROTOCOL,
                    version: "0.1.0",
                    halted: false,
                    audit_entries: 7,
                    pending_prompts: 0,
                    session_grants_count: 0,
                    indicator: "active",
                  };
            conn.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result })}\n`);
          }
        });
      });
      await new Promise<void>((resolve) => udsServer.listen(sockPath, resolve));
      cleanups.push(
        () => new Promise<void>((resolve) => udsServer.close(() => resolve()))
      );

      const client = new GuardClient({ socketPath: sockPath });
      const health = await client.health();
      expect(health.status).toBe("ok");
      expect(health.protocol).toBe(GUARD_PROTOCOL);

      const decision = await client.approve({
        task_id: "uds-task",
        addon: "vanta-prime",
        tool: "shell_exec",
        risk: "medium",
        summary: "UDS test",
      });
      expect(decision.decision).toBe("ALLOW_ONCE");
      expect(decision.audit_id).toBe(7);
    });
  }

  it("exposes Guard status on gateway /health and /api/guard/status without leaking token", async () => {
    const mock = await startMockGuardHttp(GUARD_TOKEN);
    cleanups.push(() => mock.close());

    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-guard-gw-"));
    cleanups.push(() => fs.rmSync(home, { recursive: true, force: true }));
    const workspace = path.join(home, "workspace");
    fs.mkdirSync(workspace, { recursive: true });

    let gw: GatewayHandle | null = null;
    gw = await createGateway({
      host: "127.0.0.1",
      port: 0,
      workspaceRoot: workspace,
      homeDir: home,
      token: GATEWAY_TOKEN,
      desk: null,
      guard: { url: mock.url, token: GUARD_TOKEN },
    });
    cleanups.push(() => gw!.close());

    const baseUrl = `http://127.0.0.1:${gw.port}`;

    // /health includes public guard summary without token
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).not.toContain(GUARD_TOKEN);
    const healthJson = JSON.parse(healthText) as {
      guard: { configured: boolean; protocol: string; transport: string; url: string };
    };
    expect(healthJson.guard.configured).toBe(true);
    expect(healthJson.guard.protocol).toBe(GUARD_PROTOCOL);
    expect(healthJson.guard.transport).toBe("http");
    expect(healthJson.guard.url).toBe(mock.url);

    // /api/guard/status requires gateway bearer auth
    const unauthRes = await fetch(`${baseUrl}/api/guard/status`);
    expect(unauthRes.status).toBe(401);

    // Authenticated /api/guard/status returns live Guard health without token
    const statusRes = await fetch(`${baseUrl}/api/guard/status`, {
      headers: { authorization: `Bearer ${GATEWAY_TOKEN}` },
    });
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain(GUARD_TOKEN);
    const statusJson = JSON.parse(statusText) as {
      configured: boolean;
      reachable: boolean;
      halted: boolean;
      protocol: string;
    };
    expect(statusJson.configured).toBe(true);
    expect(statusJson.reachable).toBe(true);
    expect(statusJson.halted).toBe(false);
    expect(statusJson.protocol).toBe(GUARD_PROTOCOL);

    // probeGuardStatus directly
    const direct = await probeGuardStatus({
      state: parseGuardConfig({ url: mock.url, token: GUARD_TOKEN }),
      client: new GuardClient({ url: mock.url, token: GUARD_TOKEN }),
    });
    expect(direct.reachable).toBe(true);
    expect(JSON.stringify(direct)).not.toContain(GUARD_TOKEN);
  });
});
