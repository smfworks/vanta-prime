import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  SMOKE_ENABLED,
  SmokeRun,
  collectErrors,
  gotoRoute,
  signIn,
} from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

const DESK_TOKEN = "smoke-desk-secret-token-abcdef0123456789";
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function startMockDeskGateway(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  let seq = 1;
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
  const approvals = new Map<string, Record<string, unknown>>([
    [
      "apr_smoke_1",
      {
        approval_id: "apr_smoke_1",
        session_id: "sess_seed",
        action_id: "act_seed",
        action_type: "pointer.click",
        plane: "computer",
        scope: "desk.input.pointer",
        summary: "Click Save button",
        args_sha256: "abc123",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 300_000).toISOString(),
        status: "pending",
      },
    ],
  ]);

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", protocol: "vanta.desk/v1" }));
      return;
    }
    if (req.method === "POST" && pathname === "/rpc") {
      if (req.headers.authorization !== `Bearer ${DESK_TOKEN}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        const params = body.params ?? {};
        const ok = (result: unknown) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        };
        const err = (code: number, message: string) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code, message } }));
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
              pending_approvals: [...approvals.values()].filter((a) => a.status === "pending").length,
            });
          case "desk.session.create": {
            const id = `sess_smoke_${seq++}`;
            const entry = {
              session_id: id,
              caller: String(params.caller ?? "vanta-prime"),
              scopes: (params.scopes as Record<string, string>) ?? {},
              expires_at: new Date(Date.now() + 300_000).toISOString(),
              revoked: false,
            };
            sessions.set(id, entry);
            return ok({ ...entry, token: `secret-${id}` });
          }
          case "desk.session.list":
            return err(-32601, "unknown method 'desk.session.list'");
          case "desk.session.revoke": {
            const sid = String(params.session_id ?? "");
            const entry = sessions.get(sid);
            if (entry) entry.revoked = true;
            return ok({ revoked: true, session_id: sid });
          }
          case "desk.observe":
            return ok({
              observation_id: `obs_smoke_${seq++}`,
              session_id: String(params.session_id ?? ""),
              plane: "computer",
              captured_at: new Date().toISOString(),
              coordinate_space: "logical",
              scale_factor: 2.0,
              displays: [
                { display_id: "disp:0", x: 0, y: 0, width: 2560, height: 1600, primary: true },
              ],
              focused_window_id: "win_1",
              screen_hash: "sha256:smoke123456",
              frame: {
                media_type: "image/png",
                width: 2560,
                height: 1600,
                data_base64: TINY_PNG_BASE64,
                redactions: [],
              },
              windows: [
                {
                  window_id: "win_1",
                  app_id: "org.example.app",
                  title: "Demo Window",
                  bounds: { x: 0, y: 0, width: 1280, height: 800 },
                  window_hash: "wh1",
                },
              ],
              sensitive_state: { active: false },
            });
          case "desk.approvals.list":
            return ok({
              approvals: [...approvals.values()].filter((a) => a.status === "pending"),
            });
          case "desk.approvals.resolve": {
            const card = approvals.get(String(params.approval_id ?? ""));
            if (!card) return err(-32602, "not found");
            card.status = params.decision === "approve" ? "approved" : "denied";
            return ok({ approval_card: card, execution_result: { state: "succeeded" } });
          }
          case "desk.audit.verify":
            return ok({ valid: true, verified_count: 7 });
          default:
            return err(-32601, "unknown method");
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock desk");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe.skipIf(!SMOKE_ENABLED)("Operator Console Desk panel", () => {
  it("shows setup instructions when Vanta Desk is unconfigured", async () => {
    const gateway = await smoke.gateway({
      workspaceRoot: smoke.workspace("desk-unconfigured"),
      desk: null,
    });
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);

    await gotoRoute(page, "activity/desk");
    const panel = page.locator('[data-desk-state="unconfigured"]');
    await panel.waitFor({ state: "visible", timeout: 10_000 });
    const text = await panel.innerText();
    expect(text).toContain("VANTA_DESK_URL");
    expect(text).toContain("VANTA_DESK_GATEWAY_TOKEN");
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it("renders live observation, sessions, approvals, and audit verification when connected", async () => {
    const mockDesk = await startMockDeskGateway();
    try {
      const gateway = await smoke.gateway({
        workspaceRoot: smoke.workspace("desk-connected"),
        desk: { url: mockDesk.url, token: DESK_TOKEN },
      });
      const page = await smoke.page(gateway.port);
      const errors = collectErrors(page);
      await signIn(page);

      await gotoRoute(page, "activity/desk");
      const panel = page.locator('[data-desk-state="connected"]');
      await panel.waitFor({ state: "visible", timeout: 10_000 });

      const statusText = await page.locator("#desk-status").innerText();
      expect(statusText).toContain("vanta.desk/v1");
      expect(statusText).toContain("linux-native");
      expect(statusText).toContain("ready");

      // Refresh read-only capture
      await page.getByRole("button", { name: "Refresh Capture" }).click();
      await page.locator('#desk-observe img[alt="Vanta Desk read-only capture"]').waitFor({
        state: "visible",
        timeout: 10_000,
      });
      const obsText = await page.locator("#desk-observe").innerText();
      expect(obsText).toContain("2560×1600 @ 2x");
      expect(obsText).toContain("Demo Window");

      // Create & revoke a session
      await page.getByRole("button", { name: "New read-only session" }).click();
      await page.locator("#desk-sessions").getByRole("button", { name: "Revoke" }).waitFor({
        state: "visible",
        timeout: 10_000,
      });
      await page.locator("#desk-sessions").getByRole("button", { name: "Revoke" }).click();
      await page.locator("#desk-sessions").getByText("No tracked sessions").waitFor({
        state: "visible",
        timeout: 10_000,
      });

      // Approve pending approval card
      await page.locator("#desk-approvals").getByRole("button", { name: "Approve" }).click();
      await page.locator("#desk-approvals").getByText("No pending approvals").waitFor({
        state: "visible",
        timeout: 10_000,
      });

      // Verify audit chain
      await page.locator("#desk-audit").getByRole("button", { name: "Verify Chain" }).click();
      const auditText = await page.locator("#desk-audit").innerText();
      expect(auditText).toContain("Verified");
      expect(auditText).toContain("7");

      // Desk token must never appear in the browser DOM or storage
      const leaked = await page.evaluate((secret) => {
        return (
          document.body.innerText.includes(secret) ||
          JSON.stringify(window.sessionStorage).includes(secret) ||
          JSON.stringify(window.localStorage).includes(secret)
        );
      }, DESK_TOKEN);
      expect(leaked).toBe(false);
      expect(errors).toEqual({ page: [], console: [] });
    } finally {
      await mockDesk.close();
    }
  }, 60_000);
});
