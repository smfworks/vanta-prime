import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentRuntime, type LlmProvider } from "@vanta-prime/runtime";
import { loadDefaultSettings, PolicyEngine } from "@vanta-prime/policy";
import { createGateway, type GatewayHandle } from "../server.js";
import {
  DeskClient,
  isLoopbackUrl,
  parseDeskConfig,
  sanitizeDeskMessage,
  summarizeObservationForLlm,
} from "../deskClient.js";
import { registerDeskTools } from "../deskTools.js";

const DESK_TOKEN = "desk-secret-bearer-token-9876543210abcdef";
const GATEWAY_TOKEN = "vanta-prime-test-gateway-token-0123456789";

// Minimal 1x1 transparent PNG
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

interface MockDeskServer {
  url: string;
  sessions: Map<string, { session_id: string; caller: string; scopes: Record<string, string>; expires_at: string; revoked: boolean }>;
  approvals: Map<string, Record<string, unknown>>;
  rpcCalls: Array<{ method: string; params: Record<string, unknown> }>;
  close: () => Promise<void>;
}

async function startMockDeskServer(opts?: {
  token?: string;
  supportSessionList?: boolean;
  largeFrameBytes?: number;
}): Promise<MockDeskServer> {
  const expectedToken = opts?.token ?? DESK_TOKEN;
  const sessions = new Map<
    string,
    {
      session_id: string;
      caller: string;
      scopes: Record<string, string>;
      expires_at: string;
      revoked: boolean;
    }
  >();
  const approvals = new Map<string, Record<string, unknown>>();
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let seq = 1;

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", protocol: "vanta.desk/v1" }));
      return;
    }

    if (req.method === "POST" && pathname === "/rpc") {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `unauthorized for ${expectedToken}` }));
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id: number | string | null;
          method: string;
          params?: Record<string, unknown>;
        };
        const params = body.params ?? {};
        rpcCalls.push({ method: body.method, params });

        const ok = (result: unknown) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        };
        const err = (code: number, message: string) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: { code, message },
            })
          );
        };

        switch (body.method) {
          case "desk.doctor":
            return ok({
              protocol: "vanta.desk/v1",
              version: "0.1.0",
              os: "linux",
              arch: "x86_64",
              adapter: "linux-native",
              readiness: "ready",
              sessions_active: [...sessions.values()].filter((s) => !s.revoked).length,
              pending_approvals: [...approvals.values()].filter(
                (a) => a.status === "pending"
              ).length,
            });

          case "desk.session.create": {
            const id = `sess_${seq++}`;
            const entry = {
              session_id: id,
              caller: String(params.caller ?? "vanta-prime"),
              scopes: (params.scopes as Record<string, string>) ?? {},
              expires_at: new Date(Date.now() + 300_000).toISOString(),
              revoked: false,
            };
            sessions.set(id, entry);
            return ok({
              session_id: id,
              token: `session-secret-${id}`,
              caller: entry.caller,
              scopes: entry.scopes,
              expires_at: entry.expires_at,
            });
          }

          case "desk.session.list":
            if (!opts?.supportSessionList) {
              return err(-32601, "unknown method 'desk.session.list'");
            }
            return ok({
              sessions: [...sessions.values()]
                .filter((s) => !s.revoked)
                .map(({ revoked: _revoked, ...rest }) => rest),
            });

          case "desk.session.revoke": {
            const sid = String(params.session_id ?? "");
            const entry = sessions.get(sid);
            if (!entry) return err(-32602, "session not found");
            entry.revoked = true;
            return ok({ revoked: true, session_id: sid, cancelled_approvals: 0 });
          }

          case "desk.observe": {
            const sid = String(params.session_id ?? "");
            const entry = sessions.get(sid);
            if (!entry || entry.revoked) return err(-32602, "invalid session");
            const dataBase64 = opts?.largeFrameBytes
              ? Buffer.alloc(opts.largeFrameBytes, 65).toString("base64")
              : TINY_PNG_BASE64;
            return ok({
              observation_id: `obs_${seq++}`,
              session_id: sid,
              plane: "computer",
              captured_at: new Date().toISOString(),
              coordinate_space: "logical",
              scale_factor: 2.0,
              displays: [
                {
                  display_id: "disp:0",
                  x: 0,
                  y: 0,
                  width: 2560,
                  height: 1600,
                  primary: true,
                },
              ],
              focused_window_id: "win_1",
              screen_hash: "sha256:abcdef1234567890",
              frame: {
                media_type: "image/png",
                width: 2560,
                height: 1600,
                data_base64: dataBase64,
                redactions: [{ x: 10, y: 10, width: 100, height: 40 }],
              },
              windows: [
                {
                  window_id: "win_1",
                  app_id: "org.example.editor",
                  title: "Workspace",
                  bounds: { x: 0, y: 0, width: 1280, height: 800 },
                  window_hash: "winhash_1",
                  protected: false,
                },
              ],
              sensitive_state: { active: false, redacted: true },
            });
          }

          case "desk.act": {
            const approvalId = `apr_${seq++}`;
            const card = {
              approval_id: approvalId,
              session_id: String(params.session_id),
              action_id: `act_${seq++}`,
              action_type: String(params.action_type),
              plane: String(params.plane),
              scope: "desk.input.pointer",
              summary: `Execute ${String(params.action_type)}`,
              args_sha256: "deadbeef",
              created_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + 300_000).toISOString(),
              status: "pending",
            };
            approvals.set(approvalId, card);
            return ok({
              result: {
                action_id: card.action_id,
                state: "awaiting_approval",
                approval_id: approvalId,
                scope: "desk.input.pointer",
              },
              approval_card: card,
            });
          }

          case "desk.approvals.list": {
            const includeResolved = params.include_resolved === true;
            const list = [...approvals.values()].filter(
              (a) => includeResolved || a.status === "pending"
            );
            return ok({ approvals: list });
          }

          case "desk.approvals.resolve": {
            const approvalId = String(params.approval_id ?? "");
            const card = approvals.get(approvalId);
            if (!card) return err(-32602, "approval not found");
            const decision = String(params.decision);
            card.status = decision === "approve" ? "approved" : "denied";
            card.approver = String(params.approver ?? "operator");
            card.resolved_at = new Date().toISOString();
            return ok({
              approval_card: card,
              approval_token: "single-use-secret-approval-token",
              ...(decision === "approve" && params.execute !== false
                ? { execution_result: { state: "succeeded" } }
                : {}),
            });
          }

          case "desk.audit.verify":
            return ok({ valid: true, verified_count: 12 });

          default:
            return err(-32601, `unknown method '${body.method}'`);
        }
      });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock desk server");

  return {
    url: `http://127.0.0.1:${addr.port}`,
    sessions,
    approvals,
    rpcCalls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Vanta Desk config & loopback guard", () => {
  it("treats unset VANTA_DESK_URL as unconfigured", () => {
    const state = parseDeskConfig(undefined, {});
    expect(state.configured).toBe(false);
  });

  it("rejects non-loopback URLs unless VANTA_DESK_ALLOW_REMOTE=1", () => {
    expect(isLoopbackUrl("http://127.0.0.1:18790")).toBe(true);
    expect(isLoopbackUrl("http://localhost:18790")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:18790")).toBe(true);
    expect(isLoopbackUrl("http://192.168.1.50:18790")).toBe(false);

    const blocked = parseDeskConfig(undefined, {
      VANTA_DESK_URL: "http://192.168.1.50:18790",
      VANTA_DESK_GATEWAY_TOKEN: DESK_TOKEN,
    });
    expect(blocked.configured).toBe(true);
    expect(blocked.configured && blocked.config).toBeNull();
    if (blocked.configured && blocked.config === null) {
      expect(blocked.error).toMatch(/loopback/i);
      expect(blocked.error).not.toContain(DESK_TOKEN);
    }

    const allowed = parseDeskConfig(undefined, {
      VANTA_DESK_URL: "http://192.168.1.50:18790",
      VANTA_DESK_TOKEN: DESK_TOKEN,
      VANTA_DESK_ALLOW_REMOTE: "1",
    });
    expect(allowed.configured).toBe(true);
    expect(allowed.configured && allowed.config?.token).toBe(DESK_TOKEN);
  });

  it("redacts bearer tokens from error messages", () => {
    const sanitized = sanitizeDeskMessage(
      `Auth failed with Bearer ${DESK_TOKEN} and raw ${DESK_TOKEN}`,
      DESK_TOKEN
    );
    expect(sanitized).not.toContain(DESK_TOKEN);
    expect(sanitized).toContain("[REDACTED]");
  });
});

describe("Vanta Desk gateway proxy routes", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  function makeWorkspace(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-desk-test-"));
    cleanups.push(async () => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
  }

  async function startGateway(desk: Parameters<typeof createGateway>[0]["desk"]): Promise<GatewayHandle> {
    const gw = await createGateway({
      workspaceRoot: makeWorkspace(),
      token: GATEWAY_TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
      desk,
    });
    cleanups.push(() => gw.close());
    return gw;
  }

  it("returns unconfigured status cleanly and rejects unauthenticated requests", async () => {
    const gw = await startGateway(null);
    const base = `http://127.0.0.1:${gw.port}`;

    const unauth = await fetch(`${base}/api/desk/status`);
    expect(unauth.status).toBe(401);

    const statusRes = await fetch(`${base}/api/desk/status`, {
      headers: { Authorization: `Bearer ${GATEWAY_TOKEN}` },
    });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ configured: false, healthy: false });

    const obsRes = await fetch(`${base}/api/desk/observe`, {
      method: "POST",
      headers: { Authorization: `Bearer ${GATEWAY_TOKEN}` },
    });
    expect(obsRes.status).toBe(503);
  });

  it("proxies status, sessions, observe, approvals, and audit without leaking tokens", async () => {
    const mock = await startMockDeskServer();
    cleanups.push(() => mock.close());

    const gw = await startGateway({ url: mock.url, token: DESK_TOKEN });
    const base = `http://127.0.0.1:${gw.port}`;
    const authHeaders = {
      Authorization: `Bearer ${GATEWAY_TOKEN}`,
      "Content-Type": "application/json",
    };

    // 1. Status
    const statusRes = await fetch(`${base}/api/desk/status`, { headers: authHeaders });
    const statusText = await statusRes.text();
    expect(statusRes.status).toBe(200);
    expect(statusText).not.toContain(DESK_TOKEN);
    const statusJson = JSON.parse(statusText);
    expect(statusJson.configured).toBe(true);
    expect(statusJson.healthy).toBe(true);
    expect(statusJson.doctor.adapter).toBe("linux-native");
    expect(statusJson.doctor.readiness).toBe("ready");

    // 2. Sessions create / list / revoke (never leaks session token)
    const createRes = await fetch(`${base}/api/desk/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        caller: "test-ui",
        scopes: { "desk.screen.observe": "allow" },
        ttl_seconds: 120,
      }),
    });
    const createText = await createRes.text();
    expect(createRes.status).toBe(201);
    expect(createText).not.toContain("session-secret-");
    expect(createText).not.toContain(DESK_TOKEN);
    const created = JSON.parse(createText) as { session_id: string };

    const listRes = await fetch(`${base}/api/desk/sessions`, { headers: authHeaders });
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { sessions: Array<{ session_id: string }> };
    expect(listed.sessions.some((s) => s.session_id === created.session_id)).toBe(true);

    // 3. Ephemeral observe cleans up its temporary session and returns PNG data URL
    const obsRes = await fetch(`${base}/api/desk/observe`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const obsText = await obsRes.text();
    expect(obsRes.status).toBe(200);
    expect(obsText).not.toContain(DESK_TOKEN);
    const obs = JSON.parse(obsText);
    expect(obs.displays[0].width).toBe(2560);
    expect(obs.displays[0].height).toBe(1600);
    expect(obs.image_data_url).toBe(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(obs.redactions_count).toBe(1);
    expect(mock.sessions.get(obs.session_id)?.revoked).toBe(true);

    // 4. Approvals list & decide (via desk.approvals.resolve)
    const directClient = new DeskClient({ url: mock.url, token: DESK_TOKEN });
    const actRes = await directClient.act({
      session_id: created.session_id,
      plane: "computer",
      action_type: "pointer.click",
      target: { kind: "element", element_ref: "el_save" },
    });
    const approvalId = actRes.approval_card!.approval_id;

    const apprListRes = await fetch(`${base}/api/desk/approvals`, { headers: authHeaders });
    expect(apprListRes.status).toBe(200);
    const apprList = (await apprListRes.json()) as { approvals: Array<{ approval_id: string }> };
    expect(apprList.approvals.map((a) => a.approval_id)).toContain(approvalId);

    const decideRes = await fetch(`${base}/api/desk/approvals/${approvalId}/decide`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ decision: "approve", execute: true }),
    });
    const decideText = await decideRes.text();
    expect(decideRes.status).toBe(200);
    expect(decideText).not.toContain("single-use-secret-approval-token");
    expect(decideText).not.toContain(DESK_TOKEN);
    const decided = JSON.parse(decideText);
    expect(decided.approval_card.status).toBe("approved");
    expect(decided.execution_result.state).toBe("succeeded");

    // 5. Audit verify
    const auditRes = await fetch(`${base}/api/desk/audit/verify`, { headers: authHeaders });
    expect(auditRes.status).toBe(200);
    const auditJson = await auditRes.json();
    expect(auditJson.valid).toBe(true);
    expect(auditJson.verified_count).toBe(12);

    // 6. Revoke session
    const revokeRes = await fetch(`${base}/api/desk/sessions/${created.session_id}/revoke`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).revoked).toBe(true);
  });

  it("never leaks bearer token on upstream 401 errors", async () => {
    const mock = await startMockDeskServer({ token: "different-expected-token" });
    cleanups.push(() => mock.close());

    const gw = await startGateway({ url: mock.url, token: DESK_TOKEN });
    const res = await fetch(`http://127.0.0.1:${gw.port}/api/desk/status`, {
      headers: { Authorization: `Bearer ${GATEWAY_TOKEN}` },
    });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(DESK_TOKEN);
    expect(JSON.parse(text).healthy).toBe(false);
  });
});

describe("Vanta Desk HTTP/1.1 indented-header compatibility", () => {
  it("handles vanta-desk v0.1.0 indented HTTP/1.1 response headers cleanly", async () => {
    const server = net.createServer((socket) => {
      socket.once("data", () => {
        const body = JSON.stringify({ status: "ok", protocol: "vanta.desk/v1" });
        socket.end(
          "HTTP/1.1 200 OK\r\n" +
            "        Content-Type: application/json\r\n" +
            `         Content-Length: ${Buffer.byteLength(body)}\r\n` +
            "         Connection: close\r\n\r\n" +
            body
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind");
    try {
      const client = new DeskClient({
        url: `http://127.0.0.1:${addr.port}`,
        token: DESK_TOKEN,
      });
      const health = await client.healthz();
      expect(health).toEqual({ status: "ok", protocol: "vanta.desk/v1" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("Vanta Desk agent-loop tools", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  function makeRuntime(): AgentRuntime {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-desk-rt-"));
    cleanups.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
    const settings = loadDefaultSettings(dir);
    settings.capabilities["desk.observe"] = { enabled: true, approval: "allow" };
    settings.capabilities["desk.control"] = { enabled: true, approval: "allow" };
    const policy = new PolicyEngine(settings);
    const provider: LlmProvider = {
      id: "mock",
      complete: async () => ({ content: "ok", toolCalls: [] }),
    };
    return new AgentRuntime({
      workspaceRoot: dir,
      model: "mock",
      provider,
      policy,
    });
  }

  it("skips registering desk_* tools when Vanta Desk is unconfigured", () => {
    const runtime = makeRuntime();
    registerDeskTools(runtime, null);
    expect(runtime.getRegisteredTool("desk_doctor")).toBeUndefined();
    expect(runtime.getRegisteredTool("desk_observe")).toBeUndefined();
  });

  it("registers and executes desk_* tools and bounds large observation frames", async () => {
    const mock = await startMockDeskServer({ largeFrameBytes: 200_000 });
    cleanups.push(() => mock.close());

    const runtime = makeRuntime();
    const client = new DeskClient({ url: mock.url, token: DESK_TOKEN });
    registerDeskTools(runtime, client);

    const ctx = { sessionId: "s1", agentId: "main" };

    const docOut = JSON.parse(
      await runtime.getRegisteredTool("desk_doctor")!.execute({}, ctx)
    );
    expect(docOut.adapter).toBe("linux-native");

    const sessOut = JSON.parse(
      await runtime.getRegisteredTool("desk_session_create")!.execute({}, ctx)
    );
    expect(sessOut.session_id).toBeTruthy();
    expect(sessOut.scopes).toMatchObject({
      "desk.screen.observe": "allow",
      "desk.input.pointer": "ask",
    });

    // Observe summarizes large frame without dumping raw base64 into context
    const obsRaw = await runtime.getRegisteredTool("desk_observe")!.execute(
      { session_id: sessOut.session_id },
      ctx
    );
    expect(obsRaw.length).toBeLessThan(4000);
    const obsOut = JSON.parse(obsRaw);
    expect(obsOut.frame.has_image).toBe(true);
    expect(obsOut.frame.image_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(obsOut.frame.data_base64).toBeUndefined();

    // Even if include_image_base64=true, >64KB frames are truncated safely
    const obsBounded = JSON.parse(
      await runtime.getRegisteredTool("desk_observe")!.execute(
        { session_id: sessOut.session_id, include_image_base64: true },
        ctx
      )
    );
    expect(obsBounded.frame.data_base64_truncated).toBe(true);

    // desk_act returns awaiting_approval + approval_id cleanly
    const actOut = JSON.parse(
      await runtime.getRegisteredTool("desk_act")!.execute(
        {
          session_id: sessOut.session_id,
          plane: "computer",
          action_type: "pointer.click",
          observation_id: obsOut.observation_id,
        },
        ctx
      )
    );
    expect(actOut.state).toBe("awaiting_approval");
    expect(actOut.approval_id).toBeTruthy();

    const apprList = JSON.parse(
      await runtime.getRegisteredTool("desk_approvals_list")!.execute({}, ctx)
    );
    expect(apprList.approvals.length).toBe(1);

    // Approval decisions are operator-only.
    expect(runtime.getRegisteredTool("desk_approval_decide")).toBeUndefined();
    const decided = await client.decideApproval({
      approval_id: actOut.approval_id,
      decision: "deny",
    });
    expect(decided.approval_card.status).toBe("denied");

    const audit = JSON.parse(
      await runtime.getRegisteredTool("desk_audit_verify")!.execute({}, ctx)
    );
    expect(audit.valid).toBe(true);

    const revoked = JSON.parse(
      await runtime.getRegisteredTool("desk_session_revoke")!.execute(
        { session_id: sessOut.session_id },
        ctx
      )
    );
    expect(revoked.revoked).toBe(true);

    // Direct helper check
    const summary = summarizeObservationForLlm({
      observation_id: "obs_x",
      session_id: "sess_x",
      plane: "computer",
      captured_at: new Date().toISOString(),
      coordinate_space: "logical",
      displays: [],
      screen_hash: "abc",
      windows: [],
      frame: { media_type: "image/png", data_base64: TINY_PNG_BASE64 },
    }, { includeImageBase64: true });
    expect((summary.frame as { data_base64?: string }).data_base64).toBe(TINY_PNG_BASE64);
  });
});
