import fs from "node:fs";
import path from "node:path";
import type { LlmProvider } from "@vanta-prime/runtime";
import type { Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  confirmDialog,
  connectSmokeRpc,
  gotoRoute,
  setPermission,
  signIn,
} from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

/** Calls the tool named in the prompt once, for example `fs_write {"path":"a.txt"}`. */
const scripted: LlmProvider = {
  id: "ui-approvals-provider",
  async complete(req) {
    if (req.messages.at(-1)?.role === "tool") return { content: "turn finished", toolCalls: [] };
    const prompt = req.messages.findLast((message) => message.role === "user")?.content ?? "";
    const [, name, args] = /(\w+) (\{.*\})/s.exec(prompt) ?? [];
    return {
      content: "",
      toolCalls: [{ id: `call-${name}`, name: name!, arguments: JSON.parse(args!) }],
    };
  },
};
const ask = (tool: string, args: Record<string, unknown>): string =>
  `${tool} ${JSON.stringify(args)}`;

const cards = (page: Page) => page.locator("[data-approval]");
const cardFor = (page: Page, sentence: string) =>
  page.getByRole("article", { name: sentence, exact: true });
const approve = { name: "Approve once", exact: true } as const;
const deny = { name: "Deny", exact: true } as const;
const settings = (rpc: Awaited<ReturnType<typeof connectSmokeRpc>>) =>
  rpc("settings.get") as Promise<{
    capabilities: Record<string, { enabled: boolean; approval: string }>;
    regulatory: { enabled: boolean };
  }>;
const fitsWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/**
 * Sits between the console and the gateway. Records every method sent, answers
 * stubbed methods itself, and holds a method back until the test releases it.
 */
async function intercept(
  page: Page,
  options: { stubs?: Record<string, unknown>; hold?: string }
): Promise<{ sent: string[]; release: () => void }> {
  const sent: string[] = [];
  const held: Array<() => void> = [];
  await page.routeWebSocket(/127\.0\.0\.1/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { id, method } = JSON.parse(String(message)) as { id: number; method: string };
      sent.push(method);
      const result = options.stubs?.[method];
      if (result !== undefined) ws.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
      else if (method === options.hold) held.push(() => server.send(message));
      else server.send(message);
    });
  });
  // Routing applies to pages opened after it was set up.
  await page.reload({ waitUntil: "domcontentloaded" });
  return { sent, release: () => held.splice(0).forEach((send) => send()) };
}

describe.skipIf(!SMOKE_ENABLED)("Approvals and permissions", () => {
  it("answers several requests from one inbox, with a readable diff", async () => {
    const workspaceRoot = smoke.workspace("inbox");
    fs.writeFileSync(path.join(workspaceRoot, "one.txt"), "keep\nold line\n");
    const gateway = await smoke.gateway({
      workspaceRoot,
      provider: scripted,
      approvalTimeoutMs: 40_000,
    });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "ask",
    });
    const page = await smoke.page(gateway.port, "#/library/sources");
    const errors = collectErrors(page);
    await signIn(page);
    const first = rpc("agent.prompt", {
      sessionId: "sess_first",
      prompt: ask("fs_write", { path: "one.txt", content: "keep\nnew line\n" }),
    });
    await page.locator("#approval-banner").getByText("1 approval waiting").waitFor();
    const second = rpc("agent.prompt", {
      sessionId: "sess_second",
      prompt: ask("fs_write", { path: "two.txt", content: "password=correcthorsebattery\n" }),
    });
    const banner = page.locator("#approval-banner");
    await banner.getByText("2 approvals waiting").waitFor();
    // The banner points to the requests; it does not repeat their controls.
    expect(await page.getByRole("button", approve).count()).toBe(0);
    await banner.getByRole("link", { name: "Review" }).click();

    await expect.poll(() => cards(page).count()).toBe(2);
    expect(await banner.count()).toBe(0);
    const one = cardFor(page, "The agent wants to edit one.txt.");
    const text = await one.innerText();
    for (const fact of ["Medium risk", "filesystem.writeWorkspace", "operator", "sess_first", "local"]) {
      expect(text).toContain(fact);
    }
    expect(text).toMatch(/Expires in \d+s/);
    expect(await page.getByText(/always allow|remember/i).count()).toBe(0);

    // Markers and spoken words carry the meaning, not only colour.
    const added = one.locator('[data-diff-line="add"]').filter({ hasText: "new line" });
    const removed = one.locator('[data-diff-line="remove"]').filter({ hasText: "old line" });
    expect(await added.locator("[data-diff-marker]").innerText()).toBe("+");
    expect(await removed.locator("[data-diff-marker]").innerText()).toBe("-");
    expect(await added.textContent()).toContain("Added: ");
    expect(await removed.textContent()).toContain("Removed: ");
    expect(await one.locator('[data-diff-line="context"]').first().textContent()).toContain("keep");

    // Secrets arrive already masked.
    const two = cardFor(page, "The agent wants to edit two.txt.");
    expect(await two.innerText()).toContain("password=[REDACTED]");
    expect(await page.content()).not.toContain("correcthorsebattery");

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await fitsWidth(page)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });

    await one.getByRole("button", approve).click();
    await first;
    expect(fs.readFileSync(path.join(workspaceRoot, "one.txt"), "utf8")).toBe("keep\nnew line\n");
    // The answered card stays put, so the second one does not move under the pointer.
    await one.getByText("Approved once", { exact: true }).waitFor();
    expect(await one.getByRole("button", approve).isDisabled()).toBe(true);
    expect(await cards(page).count()).toBe(2);

    await two.getByRole("button", deny).click();
    await second;
    await two.getByText("Denied", { exact: true }).waitFor();
    expect(fs.existsSync(path.join(workspaceRoot, "two.txt"))).toBe(false);

    await page.getByRole("button", { name: "Clear answered" }).click();
    await page.getByText("Nothing is waiting for you").waitFor();
    rpc.close();
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("shows a request once in its own chat, and points to requests from other sessions", async () => {
    const gateway = await smoke.gateway({
      workspaceRoot: smoke.workspace("inline"),
      provider: scripted,
      approvalTimeoutMs: 40_000,
    });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "ask",
    });
    const page = await smoke.page(gateway.port);
    const wire = await intercept(page, { hold: "approval.respond" });
    await signIn(page);
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill(ask("fs_write", { path: "mine.txt", content: "mine\n" }));
    await composer.press("Enter");
    const mine = page.locator("#stream").locator("[data-approval]");
    await mine.waitFor();
    expect(await page.getByRole("button", approve).count()).toBe(1);
    expect(await page.locator("#approval-banner").count()).toBe(0);

    const other = rpc("agent.prompt", {
      sessionId: "sess_other",
      prompt: ask("fs_write", { path: "other.txt", content: "other\n" }),
    });
    await page.locator("#approval-banner").getByText("1 approval waiting").waitFor();
    expect(await page.getByRole("button", approve).count()).toBe(1);

    // The banner and a narrow window both shrink the chat; the buttons stay in view.
    const inView = () =>
      mine.getByRole("button", approve).evaluate((node) => {
        const chat = node.closest("[data-chat-scroller]")!.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return box.top >= chat.top && box.bottom <= chat.bottom;
      });
    await expect.poll(inView).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(inView).toBe(true);
    expect(await fitsWidth(page)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });

    // No shortcut approves: keys do nothing until the button itself has focus.
    for (const key of ["a", "y", "Enter"]) await page.locator("body").press(key);
    expect(await mine.getAttribute("data-approval-state")).toBe("pending");

    // While the answer is on its way, neither button can send another one.
    await mine.getByRole("button", approve).dblclick();
    await expect.poll(() => mine.getAttribute("data-approval-state")).toBe("responding");
    expect(await mine.getByRole("button", approve).isDisabled()).toBe(true);
    expect(await mine.getByRole("button", deny).isDisabled()).toBe(true);
    expect(wire.sent.filter((method) => method === "approval.respond")).toHaveLength(1);
    wire.release();
    await page.locator("#stream").getByText("turn finished").waitFor();
    expect(await mine.count()).toBe(0);

    await gotoRoute(page, "activity/approvals");
    const link = cards(page).getByRole("link", { name: "sess_other" });
    await link.click();
    await page.locator("#stream [data-approval]").waitFor();
    await page.locator("#stream").getByRole("button", deny).click();
    await expect.poll(() => wire.sent.filter((m) => m === "approval.respond").length).toBe(2);
    wire.release();
    await other;
    rpc.close();
  }, 60_000);

  it("closes a request that nobody answered, so it cannot be submitted", async () => {
    const workspaceRoot = smoke.workspace("expiry");
    const gateway = await smoke.gateway({
      workspaceRoot,
      provider: scripted,
      approvalTimeoutMs: 3_000,
    });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "ask",
    });
    const page = await smoke.page(gateway.port, "#/activity/approvals");
    await signIn(page);
    const turn = rpc("agent.prompt", {
      sessionId: "sess_slow",
      prompt: ask("fs_write", { path: "late.txt", content: "late\n" }),
    });
    const card = cardFor(page, "The agent wants to edit late.txt.");
    await card.getByText(/^Expires in [123]s$/).waitFor();
    expect(await card.getByRole("button", approve).isEnabled()).toBe(true);
    await turn;
    await card.getByText("Expired", { exact: true }).waitFor();
    expect(await card.getByRole("button", approve).isDisabled()).toBe(true);
    expect(await card.getByRole("button", deny).isDisabled()).toBe(true);
    expect(fs.existsSync(path.join(workspaceRoot, "late.txt"))).toBe(false);
    rpc.close();
  }, 60_000);

  it("previews a preset, explains risky choices, and tests the policy", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("posture") });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    const page = await smoke.page(gateway.port, "#/settings/capabilities");
    const errors = collectErrors(page);
    await signIn(page);
    const current = page.locator("[data-current-posture]");
    await current.getByText("Current: Locked down").waitFor();

    // Every control has a name that says what it governs.
    const groups = page.locator("#capabilities").getByRole("radiogroup");
    expect(await groups.count()).toBe(17);
    for (const group of await groups.all()) {
      expect(await group.getAttribute("aria-label")).toMatch(/^Permission for \S/);
    }

    // High-risk Allow needs an explained confirmation. Cancelling changes nothing.
    const shell = page.getByRole("radiogroup", { name: "Permission for Local shell execution" });
    const allowShell = "Allow “Local shell execution” without asking?";
    await shell.getByRole("radio", { name: "Allow" }).click();
    await page.getByRole("dialog", { name: allowShell }).getByText(/high-risk/).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: allowShell }).waitFor({ state: "detached" });
    expect((await settings(rpc)).capabilities["shell.localExec"]?.enabled).toBe(false);
    // Arrow keys move between choices without granting anything.
    await shell.getByRole("radio", { name: "Off" }).focus();
    await page.keyboard.press("ArrowRight");
    expect((await settings(rpc)).capabilities["shell.localExec"]?.enabled).toBe(false);
    await shell.getByRole("radio", { name: "Allow" }).click();
    await confirmDialog(page, allowShell, "Allow without asking");
    await current.getByText("Current: Custom").waitFor();
    expect((await settings(rpc)).capabilities["shell.localExec"]).toEqual({
      enabled: true,
      approval: "allow",
    });

    // The preview lists each change and applies nothing until confirmed.
    await page.getByRole("button", { name: "Preview changes for Regulatory analyst" }).click();
    const preview = page.getByRole("dialog", { name: "Apply “Regulatory analyst”?" });
    const changes = await preview.locator("[data-change]").allInnerTexts();
    expect(changes.map((change) => change.replace(/\s+/g, " "))).toEqual([
      "Read workspace files Off → Ask me",
      "Local shell execution Allow → Off",
      "Regulatory Mode Off → On",
    ]);
    expect(await preview.innerText()).toContain("pauses every persistent run");
    expect((await settings(rpc)).regulatory.enabled).toBe(false);
    await confirmDialog(page, "Apply “Regulatory analyst”?", "Apply preset");
    await current.getByText("Current: Regulatory analyst").waitFor();
    const applied = await settings(rpc);
    expect(applied.regulatory.enabled).toBe(true);
    expect(applied.capabilities["shell.localExec"]?.enabled).toBe(false);
    expect(applied.capabilities["filesystem.readWorkspace"]).toEqual({
      enabled: true,
      approval: "ask",
    });

    // Regulatory Mode is explained in both directions.
    const mode = page.getByRole("banner").getByRole("switch", { name: "Regulatory mode" });
    await mode.click();
    await confirmDialog(page, "Turn off Regulatory Mode?", "Turn off");
    await expect.poll(() => mode.getAttribute("aria-checked")).toBe("false");
    await mode.click();
    const turnOn = page.getByRole("dialog", { name: "Turn on Regulatory Mode?" });
    await turnOn.getByText("Every persistent run pauses.").waitFor();
    await turnOn.getByRole("button", { name: "Cancel" }).click();
    expect((await settings(rpc)).regulatory.enabled).toBe(false);

    // Test this policy: ask, blocked, then allowed.
    const tester = page.locator("#policy-test");
    const outcome = tester.locator("[data-policy-outcome]");
    const test = tester.getByRole("button", { name: "Test", exact: true });
    await test.click();
    await outcome.getByText("Asks you first").waitFor();
    await tester.getByLabel("Action to test").selectOption({ label: "Run a command" });
    expect(await outcome.count()).toBe(0);
    await test.click();
    await outcome.getByText("Blocked", { exact: true }).waitFor();
    await setPermission(page, "Read workspace files", "Allow");
    await tester.getByLabel("Action to test").selectOption({ label: "Read a file" });
    await test.click();
    await outcome.getByText("Allowed", { exact: true }).waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await fitsWidth(page)).toBe(true);
    rpc.close();
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("links a blocked tool to its exact control without turning it on", async () => {
    const gateway = await smoke.gateway({
      workspaceRoot: smoke.workspace("blocked"),
      provider: scripted,
    });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    const page = await smoke.page(gateway.port);
    await signIn(page);
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill(ask("shell_exec", { command: "ls" }));
    await composer.press("Enter");
    const step = page.locator('[data-tool-step="shell_exec"][data-state="blocked"]');
    await step.waitFor();
    expect(await step.innerText()).toContain("is OFF by default");
    await step.getByRole("link", { name: "Review shell.localExec in Settings" }).click();

    const control = page.locator('[data-capability="shell.localExec"]');
    await expect.poll(() => control.getAttribute("data-highlighted")).toBe("true");
    await expect
      .poll(() =>
        control.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= window.innerHeight;
        })
      )
      .toBe(true);
    expect(await control.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    expect(await control.getAttribute("data-mode")).toBe("off");
    expect((await settings(rpc)).capabilities["shell.localExec"]?.enabled).toBe(false);
    rpc.close();
  }, 60_000);

  it("asks before stopping one subagent or restoring a run checkpoint", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("destructive") });
    const createdAt = "2026-01-01T00:00:00.000Z";
    const run = {
      runId: "run_1",
      sessionId: "sess_run",
      state: "paused",
      profile: "local",
      budget: { maxRounds: 5, maxWallClockMs: 60_000, maxTotalTokens: null },
      usage: { roundsCompleted: 2, activeMs: 1_000, totalTokens: 10 },
      contract: { outcome: "o", verification: "v", constraints: "", boundaries: "", stopWhen: "" },
      gates: [],
      gateResults: [],
      ledger: { entries: [] },
      checkpoints: [{ round: 1, snapshotId: "snap_1", createdAt }],
    };
    const child = {
      id: "sub_1",
      name: "Reviewer",
      role: "worker",
      status: "running",
      backend: "local",
      capabilities: [],
      createdAt,
      task: "review a draft",
    };
    const page = await smoke.page(gateway.port, "#/automate/subagents");
    const { sent } = await intercept(page, {
      stubs: {
        "subagent.list": { subagents: [child] },
        "subagent.kill": { killed: true, record: { ...child, status: "killed" } },
        "persistent.status": run,
        "persistent.rollback": run,
      },
    });
    await signIn(page);

    await page.locator("#subagents").getByRole("button", { name: "Stop Reviewer", exact: true }).click();
    await confirmDialog(page, "Stop this subagent?", "Cancel");
    expect(sent).not.toContain("subagent.kill");
    await page.locator("#subagents").getByRole("button", { name: "Stop Reviewer", exact: true }).click();
    await confirmDialog(page, "Stop this subagent?", "Stop subagent");
    await expect.poll(() => sent).toContain("subagent.kill");

    await gotoRoute(page, "automate/persistent");
    const restore = page.locator("#persistent").getByRole("button", { name: "Restore" });
    await restore.click();
    await confirmDialog(page, "Restore the checkpoint from round 1?", "Cancel");
    expect(sent).not.toContain("persistent.rollback");
    await restore.click();
    await confirmDialog(page, "Restore the checkpoint from round 1?", "Restore checkpoint");
    await expect.poll(() => sent).toContain("persistent.rollback");
  }, 60_000);
});
