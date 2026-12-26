import { afterEach, expect, it } from "vitest";
import { MemoryStore } from "@vanta-prime/memory";
import { PolicyEngine, loadDefaultSettings } from "@vanta-prime/policy";
import { SmokeRun, TOKEN, connectSmokeRpc, gotoRoute, SMOKE_ENABLED, smokeBotClient, waitForConnection, dismissWizardIfOpen } from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
it.skipIf(!SMOKE_ENABLED)("keeps switching responsive during concurrent long responses", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const content = "Review paragraph.\n\n".repeat(500) + "Review complete.";
  const { port } = await smoke.gateway({
    workspaceRoot: smoke.workspace("transcripts"),
    provider: { id: "fixture", complete: async request => {
      request.onTextDelta?.("Reviewing");
      await gate;
      return { content, toolCalls: [] };
    } },
  });
  const page = await smoke.servedPage(port, undefined, p => p.emulateMedia({ reducedMotion: "reduce" }));
  await waitForConnection(page, "online");
  await dismissWizardIfOpen(page);
  const client = await smokeBotClient(page);
  const rail = page.getByRole("navigation", { name: "Bot rail" });
  try {
    for (const botId of ["review", "research"]) {
      await client.call("bots.create", { operationId: botId, templateId: "writing-coach", profile: { id: botId } });
      const { sessionId } = await client.call<{ sessionId: string }>("botSessions.create", { botId });
      await client.call("botChat.send", { botId, sessionId, clientMessageId: "first", prompt: "Review draft" });
    }
    const busy = rail.locator('[data-avatar-state="thinking"]');
    await expect.poll(() => busy.count(), { timeout: 10000 }).toBe(2);
    expect(await busy.first().locator(".vp-thinking").evaluate(node => getComputedStyle(node).animationName)).toBe("none");
    await rail.locator('a[href="#/bots/review/chat"]').click();
    await page.getByRole("log").waitFor();
  } finally {
    release();
  }
  await page.getByRole("log").getByText("Review complete.", { exact: true }).waitFor();
  await rail.locator('a[href="#/bots/research/chat"]').click();
  await page.locator("main h2").filter({ hasText: "research" }).first().waitFor({ timeout: 5000 });
  await page.locator("#chat-message").fill("Follow up");
  expect(await page.locator("#chat-message").inputValue()).toBe("Follow up");
}, 60000);


it.skipIf(!SMOKE_ENABLED)("reads a long legacy transcript through frozen v1 and the console", async () => {
  const workspaceRoot = smoke.workspace("history");
  const history = new MemoryStore(workspaceRoot, new PolicyEngine(loadDefaultSettings(workspaceRoot)));
  const sessionId = "history";
  try {
    for (let i = 0; i < 200; i++) {
      await history.appendTurn({
        sessionId, agentId: "primary", role: i % 2 ? "assistant" : "user",
        content: "Review entry " + i,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      });
    }
  } finally {
    history.close();
  }
  const legacy = await smoke.gateway({ workspaceRoot });
  const operator = await connectSmokeRpc(legacy.port, TOKEN);
  try {
    expect(await operator("audit.verify")).toMatchObject({ ok: false, count: 0 });
    expect(await operator("audit.migrateAnchor", { expectedCount: 0 })).toMatchObject({ rowCount: 0 });
    expect(await operator("audit.verify")).toMatchObject({ ok: true, count: 0 });
    expect(await operator("health")).toMatchObject({ status: "integrity_lockdown" });
  } finally {
    operator.close();
    await smoke.closeGateway(legacy);
  }
  const { port } = await smoke.gateway({ workspaceRoot });
  const rpc = await connectSmokeRpc(port, TOKEN);
  try {
    expect(await rpc("gateway.apiVersion")).toMatchObject({ rpcVersion: "1.0" });
    expect(await rpc("sessions.get", { sessionId, offset: 199 })).toMatchObject({
      total: 200, entries: [{ content: "Review entry 199" }],
    });
  } finally {
    rpc.close();
  }
  const page = await smoke.servedPage(port);
  await waitForConnection(page, "online");
  await dismissWizardIfOpen(page);
  await gotoRoute(page, "chat/" + sessionId);
  await page.locator("#stream").getByText("Review entry 199", { exact: true }).waitFor();
  await page.locator("#chat-message").fill("Next review", { timeout: 5000 });
  expect(await page.locator("#chat-message").inputValue()).toBe("Next review");
}, 60000);
