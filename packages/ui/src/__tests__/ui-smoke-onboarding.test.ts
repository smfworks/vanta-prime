import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { scaffoldPlugin } from "@vanta-prime/create-vanta-plugin";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  connectSmokeRpc,
  dismissWizardIfOpen,
  gotoRoute,
  submitToken,
  waitForConnection,
} from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

const echoProvider: LlmProvider = {
  id: "ui-onboarding-provider",
  complete: async () => ({ content: "FIRST TASK DONE", toolCalls: [] }),
};

const progress = (page: Page): Promise<string | null> =>
  page.evaluate(() => window.localStorage.getItem("vanta.setupProgress"));

const wizardOf = (page: Page) => page.getByRole("dialog", { name: "Setup Wizard" });

const focusInWizard = (page: Page): Promise<boolean> =>
  page.evaluate(
    () => document.activeElement?.closest('dialog[aria-label="Setup Wizard"]') != null
  );

/** Everywhere a token could outlive the launch, except this tab's own storage. */
async function expectTokenOnlyInTab(page: Page): Promise<void> {
  expect(page.url()).not.toContain(TOKEN);
  expect(await page.evaluate(() => window.location.hash)).not.toContain("token");
  expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toContain(TOKEN);
  expect(await page.evaluate(() => JSON.stringify({ ...window.localStorage }))).not.toContain(
    TOKEN
  );
  expect(await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))).toBe(TOKEN);
}

async function useMockProvider(page: Page): Promise<void> {
  await page.locator("#wizard-provider-kind").selectOption("mock");
  await page.locator("#wizard-provider-id").fill("setup-mock");
  await page.locator("#wizard-provider-label").fill("Setup mock");
  await page.locator("#wizard-provider-model").fill("setup-mock-model");
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.locator('[data-provider-test="ok"]').waitFor({ state: "attached", timeout: 10_000 });
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("heading", { name: "Choose what the agent may do" }).waitFor();
}

describe.skipIf(!SMOKE_ENABLED)("Operator Console launch and onboarding", () => {
  it("connects from a launch link and removes the token before anything else", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("launch") });
    const requested: string[] = [];
    let errors!: ReturnType<typeof collectErrors>;
    const page = await smoke.servedPage(gateway.port, undefined, (fresh) => {
      errors = collectErrors(fresh);
      fresh.on("request", (request) => requested.push(request.url()));
    });

    // No paste step: the connection screen never has to be submitted.
    await waitForConnection(page, "online");
    await expectTokenOnlyInTab(page);
    expect(requested.every((url) => url.startsWith(`http://127.0.0.1:${gateway.port}/`))).toBe(true);
    expect(requested.some((url) => url.includes(TOKEN))).toBe(false);

    // A reload keeps the tab signed in, on the gateway's own custom port.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForConnection(page, "online");
    await dismissWizardIfOpen(page);
    await gotoRoute(page, "settings/connection");
    await page.getByText(`http://127.0.0.1:${gateway.port}`, { exact: true }).waitFor();
    await page.goBack();
    expect(page.url()).not.toContain("token");

    // The page runs without a single content security policy violation.
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  }, 60_000);

  it("keeps a combined route and ignores an address saved for another gateway", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("route") });
    const page = await smoke.servedPage(
      gateway.port,
      `#/activity/audit?token=${TOKEN}`,
      async (fresh) => {
        await fresh.addInitScript(() => {
          if (!window.localStorage.getItem("vp_gateway_address")) {
            window.localStorage.setItem("vp_gateway_address", "http://127.0.0.1:1");
          }
        });
      }
    );
    await waitForConnection(page, "online");
    await expectTokenOnlyInTab(page);
    await page.locator('main[data-route="activity/audit"]').waitFor({ state: "visible" });

    // The same link opened in a tab that already shows the console.
    await page.evaluate((token) => {
      window.location.hash = `token=${token}`;
    }, TOKEN);
    await expect.poll(() => page.url()).not.toContain("token");
    await waitForConnection(page, "online");
    await expectTokenOnlyInTab(page);
  }, 60_000);

  it("still offers manual sign-in, on the gateway's own address", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("manual") });
    const page = await smoke.servedPage(gateway.port, "");
    await page.locator("#gateway-token").waitFor({ state: "visible", timeout: 10_000 });
    expect(await page.locator("#gateway-address").inputValue()).toBe(
      `http://127.0.0.1:${gateway.port}`
    );
    await submitToken(page);
    await waitForConnection(page, "online");
  }, 60_000);

  it("changes one provider and preserves every other entry, field and chain", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("providers") });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    const providers = {
      activeId: "chat-main",
      entries: [
        {
          id: "chat-main",
          label: "Main chat",
          kind: "mock",
          baseUrl: "",
          model: "model-a",
          maxTokens: 2048,
          timeoutMs: 30_000,
          roles: ["chat", "vision"],
          declaredHosts: ["127.0.0.1", "cdn.example.com"],
          secretRef: "env:EXAMPLE_MAIN_KEY",
        },
        {
          id: "media-one",
          label: "Media",
          kind: "local-http",
          baseUrl: "http://media.example.com/v1",
          model: "image-model",
          timeoutMs: 90_000,
          roles: ["media"],
          declaredHosts: ["media.example.com"],
          secretRef: "env:EXAMPLE_MEDIA_KEY",
        },
        {
          id: "chat-backup",
          label: "Backup chat",
          kind: "mock",
          baseUrl: "",
          model: "model-b",
          roles: ["chat"],
          declaredHosts: [],
          secretRef: "none",
        },
      ],
      fallbackChains: {
        chat: ["chat-main", "chat-backup"],
        vision: ["chat-main"],
        embeddings: [],
        media: ["media-one"],
      },
    };
    type Saved = { providers: typeof providers };
    const before = ((await rpc("settings.update", { providers })) as Saved).providers;

    const page = await smoke.servedPage(gateway.port);
    await waitForConnection(page, "online");
    // A configured gateway does not interrupt with setup.
    await page.getByRole("button", { name: "Setup wizard" }).click();
    await wizardOf(page).waitFor({ state: "visible" });
    await expect.poll(() => page.locator("#wizard-provider-model").inputValue()).toBe("model-a");
    // Only secretRef is stored, and the form must show it instead of "none".
    expect(await page.locator("#wizard-provider-api-key-ref").inputValue()).toBe(
      "env:EXAMPLE_MAIN_KEY"
    );
    await page.getByText("The other 2 stay as they are.", { exact: false }).waitFor();
    await page.locator("#wizard-provider-api-key-ref").fill("none");
    await page.locator("#wizard-provider-model").fill("model-new");
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.locator('[data-provider-test="ok"]').waitFor({ state: "attached" });
    // Editing after a test makes its result worthless.
    await page.locator("#wizard-provider-label").fill("Main chat 2");
    expect(await page.getByRole("button", { name: "Save and continue" }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.locator('[data-provider-test="ok"]').waitFor({ state: "attached" });
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByRole("heading", { name: "Choose what the agent may do" }).waitFor();

    const after = ((await rpc("settings.get")) as Saved).providers;
    expect(after.entries[0]).toEqual({
      ...before.entries[0],
      label: "Main chat 2",
      model: "model-new",
      apiKeyRef: "none",
      secretRef: "none",
    });
    expect(after.entries.slice(1)).toEqual(before.entries.slice(1));
    expect(after.fallbackChains).toEqual(before.fallbackChains);
    expect(after.activeId).toBe("chat-main");
    rpc.close();
  }, 60_000);

  it("reports a failed provider test truthfully and never replaces custom permissions unasked", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("truthful") });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "ask",
    });
    const page = await smoke.servedPage(gateway.port);
    await waitForConnection(page, "online");
    await wizardOf(page).waitFor({ state: "visible", timeout: 10_000 });
    await page.locator("#wizard-provider-base-url").fill("http://127.0.0.1:1/v1");
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.locator('[data-provider-test="failed"]').waitFor({ state: "attached" });
    expect(await wizardOf(page).getByRole("alert").innerText()).toMatch(
      /Nothing answered at this address/
    );
    expect(await page.getByRole("button", { name: "Save and continue" }).isDisabled()).toBe(true);

    await useMockProvider(page);
    expect(
      await page.getByRole("radio", { name: "Keep my current permissions" }).isChecked()
    ).toBe(true);
    await page.getByRole("button", { name: "Apply and continue" }).click();
    await page.getByRole("heading", { name: /Add a first validated source/ }).waitFor();
    const settings = (await rpc("settings.get")) as {
      capabilities: Record<string, { enabled: boolean }>;
    };
    expect(settings.capabilities["shell.localExec"]?.enabled).toBe(true);
    rpc.close();
  }, 60_000);

  it("works by keyboard, traps focus, and closes on Escape as a skip", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("keyboard") });
    const page = await smoke.servedPage(gateway.port);
    await waitForConnection(page, "online");
    const wizard = wizardOf(page);
    await wizard.waitFor({ state: "visible", timeout: 10_000 });
    await expect.poll(() => focusInWizard(page)).toBe(true);

    for (const key of ["Tab", "Shift+Tab"]) {
      const seen = new Set<string>();
      for (let i = 0; i < 25; i += 1) {
        await page.keyboard.press(key);
        expect(await focusInWizard(page), `${key} ${i}`).toBe(true);
        seen.add(
          await page.evaluate(() => {
            const node = document.activeElement as HTMLElement;
            return node.id || node.textContent || "";
          })
        );
      }
      // It cycles through the form and does not get stuck on one control.
      expect(seen.size, key).toBeGreaterThan(8);
      expect(seen.has("wizard-provider-model"), key).toBe(true);
    }

    await page.keyboard.press("Escape");
    await wizard.waitFor({ state: "hidden", timeout: 5000 });
    expect(await progress(page)).toBe("skipped:1");

    // Focus returns to the control that opened the wizard.
    const opener = page.getByRole("button", { name: "Setup wizard" });
    await opener.focus();
    await page.keyboard.press("Enter");
    await wizard.waitFor({ state: "visible" });
    await expect.poll(() => focusInWizard(page)).toBe(true);
    await page.keyboard.press("Escape");
    await wizard.waitFor({ state: "hidden" });
    expect(await opener.evaluate((node) => node === document.activeElement)).toBe(true);
  }, 60_000);

  it("records a skip as a skip, and resumes where it stopped", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("skip") });
    const page = await smoke.servedPage(gateway.port);
    await waitForConnection(page, "online");
    await wizardOf(page).waitFor({ state: "visible", timeout: 10_000 });
    await useMockProvider(page);
    await page.getByRole("button", { name: "Skip for now" }).click();
    await wizardOf(page).waitFor({ state: "hidden" });
    await page.getByText("Setup skipped for now", { exact: false }).waitFor();
    expect(await page.getByText("Setup is complete", { exact: false }).count()).toBe(0);
    expect(await progress(page)).toBe("skipped:2");

    // It does not nag after a reload, but it can be resumed.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForConnection(page, "online");
    await gotoRoute(page, "settings/connection");
    expect(await wizardOf(page).count()).toBe(0);
    await page.getByRole("button", { name: "Resume setup" }).click();
    await page.getByRole("heading", { name: "Choose what the agent may do" }).waitFor();
  }, 60_000);

  it("ends with a first task that lands in Chat, ready to send", async () => {
    const gateway = await smoke.gateway({
      workspaceRoot: smoke.workspace("complete"),
      provider: echoProvider,
    });
    let errors!: ReturnType<typeof collectErrors>;
    const page = await smoke.servedPage(gateway.port, `#/settings/connection&token=${TOKEN}`, (fresh) => {
      errors = collectErrors(fresh);
    });
    await waitForConnection(page, "online");
    await wizardOf(page).waitFor({ state: "visible", timeout: 10_000 });
    await useMockProvider(page);

    // With everything off, the file task says what it needs.
    await page.getByRole("button", { name: "Apply and continue" }).click();
    await page.getByRole("button", { name: "Complete setup" }).click();
    await page.getByRole("heading", { name: /Setup is complete/ }).waitFor();
    expect(await progress(page)).toBe("completed");
    const summarize = page.locator('[data-first-task="summarize"]');
    expect(await page.locator("[data-first-task]").count()).toBe(3);
    expect(await summarize.isDisabled()).toBe(true);
    expect(await summarize.innerText()).toContain("Needs “Read workspace files”");

    // Going back to change the posture makes it available.
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("radio", { name: "Locked down" }).focus();
    await page.keyboard.press("ArrowDown");
    expect(await page.getByRole("radio", { name: "Observer" }).isChecked()).toBe(true);
    await page.getByRole("button", { name: "Apply and continue" }).click();
    await page.getByRole("button", { name: "Complete setup" }).click();
    await summarize.click();

    await wizardOf(page).waitFor({ state: "hidden" });
    await page.locator('main[data-route="chat/conversation"]').waitFor({ state: "visible" });
    const composer = page.getByPlaceholder("Give Vanta Prime a task…");
    await expect.poll(() => composer.inputValue()).toMatch(/^Read README\.md in my workspace/);
    await expect
      .poll(() => composer.evaluate((node) => node === document.activeElement))
      .toBe(true);
    expect(await page.locator("#stream [data-message-role]").count()).toBe(0);

    await page.keyboard.press("Enter");
    await page.locator("#stream").getByText("FIRST TASK DONE").waitFor({ timeout: 10_000 });
    expect(await progress(page)).toBe("completed");
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  }, 60_000);

  it("runs a plugin panel's inline script and bridge under the gateway's policy", async () => {
    const home = smoke.workspace("plugin");
    const gateway = await smoke.gateway({ workspaceRoot: path.join(home, "workspace") });
    const { pluginDir, id } = scaffoldPlugin({
      dir: path.join(home, "plugin"),
      id: "example.panel",
      withUi: true,
    });
    fs.writeFileSync(
      path.join(pluginDir, "panel.html"),
      `<!doctype html><html><head><style>h1 { color: rgb(1, 2, 3); }</style></head><body>
      <h1>Panel</h1><p id="title">waiting</p><p id="net">waiting</p>
      <script>
        const panel = { type: "vanta.plugin.ui", pluginId: "example.panel" };
        addEventListener("message", (event) => {
          if (event.data.type !== "vanta.plugin.ui.result") return;
          document.getElementById("title").textContent = event.data.ok
            ? "bridge ok" : "bridge failed: " + event.data.error;
        });
        parent.postMessage({ ...panel, panelId: PANEL_ID, method: "panel.ready", id: "1" }, "*");
        fetch("http://127.0.0.1:${gateway.port}/health").then(
          () => { document.getElementById("net").textContent = "network open"; },
          () => { document.getElementById("net").textContent = "network blocked"; }
        );
      </script></body></html>`
    );
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "vanta-plugin.json"), "utf8")
    ) as { permissions: Record<string, unknown>; contributes: { ui: Array<{ id: string }> } };
    const panelId = manifest.contributes.ui[0]!.id;
    const panelPath = path.join(pluginDir, "panel.html");
    fs.writeFileSync(
      panelPath,
      fs.readFileSync(panelPath, "utf8").replace("PANEL_ID", JSON.stringify(panelId))
    );
    await rpc("plugins.install", { sourceDir: pluginDir });
    await rpc("plugins.enable", { id, approvedPermissions: manifest.permissions });

    const page = await smoke.servedPage(gateway.port);
    await waitForConnection(page, "online");
    await dismissWizardIfOpen(page);
    await gotoRoute(page, "library/plugins");
    const frame = page.frameLocator(`iframe[data-plugin-panel="example.panel:${panelId}"]`);
    await frame.getByText("bridge ok").waitFor({ timeout: 10_000 });
    await frame.getByText("network blocked").waitFor({ timeout: 10_000 });
    expect(
      await frame.locator("h1").evaluate((node) => getComputedStyle(node).color)
    ).toBe("rgb(1, 2, 3)");
    // The sandbox keeps the panel away from the console and its token.
    expect(await frame.locator("body").evaluate(() => window.origin)).toBe("null");
    rpc.close();
  }, 60_000);
});
