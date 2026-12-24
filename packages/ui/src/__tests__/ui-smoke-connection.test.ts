import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  connectSmokeRpc,
  gotoRoute,
  signIn,
  probeBotCapabilities,
  submitToken,
  waitForConnection,
} from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

const echo: LlmProvider = {
  id: "ui-connection-provider",
  complete: async (req) => ({
    content: `echo:${req.messages[req.messages.length - 1]?.content ?? ""}`,
    toolCalls: [],
  }),
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

describe.skipIf(!SMOKE_ENABLED)("Operator Console connection", () => {
  it.each([200, 404, 503] as const)("keeps chat available after capability response %i", async status => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("discovery") });
    const page = await smoke.page(gateway.port);
    await probeBotCapabilities(page, status);
    await waitForConnection(page, "online");
  }, 60_000);
  it("explains a rejected token, and never stores it", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("token") });
    const page = await smoke.page(gateway.port);

    await submitToken(page, "not-the-gateway-token-0123456789");
    const problem = page.locator('[data-connection-error="unauthorized"]');
    await problem.waitFor({ state: "visible", timeout: 10_000 });
    expect(await problem.innerText()).toMatch(/rejected this token \(401\)/);
    expect(await page.locator("main").count()).toBe(0);
    expect(
      await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))
    ).toBeNull();

    await submitToken(page);
    await waitForConnection(page, "online");
  }, 60_000);

  it("reports an unreachable gateway and connects on retry", async () => {
    const port = await freePort();
    const page = await smoke.page(port);
    expect(await page.locator("#gateway-address").inputValue()).toBe(`http://127.0.0.1:${port}`);
    expect(await page.getByText("Local", { exact: true }).count()).toBe(1);

    await submitToken(page);
    const problem = page.locator('[data-connection-error="unreachable"]');
    await problem.waitFor({ state: "visible", timeout: 15_000 });
    const text = await problem.innerText();
    expect(text).toContain(`http://127.0.0.1:${port}`);
    expect(text).toMatch(/running and reachable/);
    expect(text).toContain("VANTA_ALLOWED_ORIGINS");

    await smoke.gateway({ workspaceRoot: smoke.workspace("retry"), port });
    await page.getByRole("button", { name: "Retry" }).click();
    await waitForConnection(page, "online");
  }, 60_000);

  it("uses and remembers an edited gateway address, and strips a token from the URL", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("address") });
    const page = await smoke.page(await freePort(), "?token=wrong-token-in-url-0123456789#/activity/audit");
    await page.locator("[data-connection-error]").waitFor({ state: "visible", timeout: 15_000 });
    expect(page.url()).not.toContain("token=");
    expect(new URL(page.url()).hash).toBe("#/activity/audit");

    await page.locator("#gateway-address").fill("not a valid address");
    expect(await page.getByRole("button", { name: "Retry" }).isDisabled()).toBe(true);
    await page.locator("#gateway-address").fill(`127.0.0.1:${gateway.port}`);
    await signIn(page);
    await page.locator('main[data-route="activity/audit"]').waitFor({ state: "visible" });

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.locator("#gateway-address").waitFor({ state: "visible" });
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await page.locator("#gateway-address").inputValue()).toBe(
      `http://127.0.0.1:${gateway.port}`
    );
    expect(await page.locator("#gateway-token").inputValue()).toBe("");
    const stored = await page.evaluate(() => JSON.stringify(window.localStorage));
    expect(stored).not.toContain(TOKEN);
  }, 60_000);

  it("shows a dropped connection, restores the prompt, and refreshes after reconnecting", async () => {
    const workspaceRoot = smoke.workspace("reconnect");
    let hold = false;
    const provider: LlmProvider = {
      id: "ui-reconnect-provider",
      complete: async (req) => {
        if (hold) await new Promise((resolve) => setTimeout(resolve, 60_000).unref());
        return echo.complete(req);
      },
    };
    const first = await smoke.gateway({ workspaceRoot, provider });
    const page = await smoke.page(first.port);
    const errors = collectErrors(page);
    await signIn(page);
    const input = page.getByPlaceholder("Give Vanta Prime a task…");
    await input.fill("before the restart");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.locator("#stream").getByText("echo:before the restart").waitFor({ state: "visible", timeout: 10_000 });

    hold = true;
    await input.fill("lost in transit");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByLabel("Streaming assistant response").waitFor({ state: "visible" });
    await first.close();
    await waitForConnection(page, "reconnecting");
    await page.locator("#reconnecting-bar").waitFor({ state: "visible" });
    await page.locator('[aria-live="assertive"]').filter({ hasText: "Reconnecting." }).waitFor();
    await expect.poll(() => input.inputValue()).toBe("lost in transit");
    await page.locator('[data-toast="error"]').waitFor({ state: "visible" });
    // The status stays visible in other areas too.
    await gotoRoute(page, "library/sources");
    await page.locator("#reconnecting-bar").waitFor({ state: "visible" });
    await gotoRoute(page, "chat");

    hold = false;
    const second = await smoke.gateway({ workspaceRoot, provider, port: first.port });
    const sessionId = await page.evaluate(() => window.localStorage.getItem("vp_active_session"));
    const rpc = await connectSmokeRpc(second.port, TOKEN);
    await rpc("agent.prompt", { sessionId, prompt: "sent while away" });
    await rpc("agent.prompt", { sessionId: "another-session", prompt: "new session" });
    rpc.close();
    await waitForConnection(page, "online", 25_000);
    await page.locator("#reconnecting-bar").waitFor({ state: "hidden" });
    await page.locator('[aria-live="polite"]').filter({ hasText: "Connection restored." }).waitFor();
    await page.locator("#stream").getByText("echo:sent while away").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator('[data-session-id="another-session"]').waitFor({ state: "visible" });
    expect(errors.page).toEqual([]);
  }, 90_000);

  it("returns to the connection screen when the token changes during an outage", async () => {
    const workspaceRoot = smoke.workspace("rotated");
    const first = await smoke.gateway({ workspaceRoot });
    const page = await smoke.page(first.port);
    await signIn(page);
    await first.close();
    await waitForConnection(page, "reconnecting");
    await smoke.gateway({
      workspaceRoot,
      port: first.port,
      token: "rotated-gateway-token-0123456789",
    });
    await page
      .locator('[data-connection-error="unauthorized"]')
      .waitFor({ state: "visible", timeout: 25_000 });
    expect(
      await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))
    ).toBeNull();
  }, 60_000);

  it("shows an integrity lockdown in every area", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("lockdown") });
    const page = await smoke.page(gateway.port);
    await page.routeWebSocket(/127\.0\.0\.1/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const call = JSON.parse(String(message)) as { id: number; method: string };
        if (call.method !== "integrity.status") {
          server.send(message);
          return;
        }
        const lockdown = {
          active: true,
          reason: "Audit chain verification failed.",
          detectedAt: "2026-01-01T00:00:00.000Z",
        };
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: { ok: false, lockdown } }));
      });
    });
    await signIn(page);
    for (const route of [
      "chat",
      "activity/audit",
      "automate/schedules",
      "library/sources",
      "settings/capabilities",
    ]) {
      await gotoRoute(page, route);
      const banner = page.getByRole("alert").filter({ hasText: "INTEGRITY LOCKDOWN" });
      await banner.waitFor({ state: "visible", timeout: 5000 });
      expect(await banner.innerText()).toContain("Audit chain verification failed.");
    }
  }, 60_000);

  it("keeps a failed panel request local and lets the operator retry it", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("partial") });
    const page = await smoke.page(gateway.port);
    let failing = true;
    await page.routeWebSocket(/127\.0\.0\.1/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const call = JSON.parse(String(message)) as { id: number; method: string };
        if (failing && call.method === "sources.list") {
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: call.id,
              error: { code: -32603, message: "Source index is locked." },
            })
          );
          return;
        }
        server.send(message);
      });
    });
    await signIn(page);
    await gotoRoute(page, "library/sources");
    const problem = page.getByRole("alert").filter({ hasText: "Couldn't load sources" });
    await problem.waitFor({ state: "visible", timeout: 10_000 });
    expect(await problem.innerText()).toContain("Source index is locked.");
    // An unloaded list must not look like an empty one.
    expect(await page.locator("#sources").count()).toBe(0);
    await waitForConnection(page, "online");
    await gotoRoute(page, "activity/audit");
    await page.locator("#audit").waitFor({ state: "visible" });
    expect(await page.getByRole("alert").count()).toBe(0);

    failing = false;
    await gotoRoute(page, "library/sources");
    await problem.getByRole("button", { name: "Retry" }).click();
    await page.locator("#sources").waitFor({ state: "visible", timeout: 10_000 });
    expect(await problem.count()).toBe(0);
  }, 60_000);
});
