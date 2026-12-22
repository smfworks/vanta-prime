import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { AxeResults } from "axe-core";
import type { Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import {
  digestSkillDirectory,
  generateIndexKeyPair,
  signIndex,
  type SignedIndexPayload,
} from "@vanta-prime/skills";
import { CONSOLE_AREAS } from "../consoleNav.js";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  confirmDialog,
  connectSmokeRpc,
  dismissWizardIfOpen,
  gotoRoute,
  waitForConnection,
} from "./smokeHarness.js";

const AXE = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

const VIEWS = CONSOLE_AREAS.flatMap((area) =>
  area.views.map((view) => (area.id === "chat" ? "chat" : `${area.id}/${view.id}`))
);

const WORKFLOW = `apiVersion: vanta.workflows/v1
name: greet
version: 1.0.0
description: Says hello.
inputs:
  message:
    type: string
    description: What to say.
  times:
    type: integer
    default: 2
  loud:
    type: boolean
    required: false
capabilities: []
budget:
  profile: local
steps:
  - id: echo
    name: Echo message
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
outputs:
  values:
    text: "{{ steps.echo.outputs.text }}"
`;

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

/** Served by the gateway itself, so its Content-Security-Policy applies. */
async function open(
  name: string,
  prepare?: (page: Page) => Promise<void> | void
): Promise<{
  page: Page;
  workspace: string;
  port: number;
  errors: ReturnType<typeof collectErrors>;
}> {
  const workspace = smoke.workspace(name);
  const { port } = await smoke.gateway({
    workspaceRoot: workspace,
    provider: {
      id: "power-provider",
      complete: async () => ({ content: "Understood.", toolCalls: [] }),
    },
  });
  let errors!: ReturnType<typeof collectErrors>;
  const page = await smoke.servedPage(port, undefined, async (fresh) => {
    errors = collectErrors(fresh);
    fresh.setDefaultTimeout(8_000);
    await prepare?.(fresh);
  });
  await waitForConnection(page, "online");
  await dismissWizardIfOpen(page);
  return { page, workspace, port, errors };
}

const palette = (page: Page) => page.getByRole("dialog", { name: "Command palette" });
const activeView = (page: Page) => page.locator("main").getAttribute("data-route");
const focusedId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");
const themeOf = (page: Page) =>
  page.evaluate(() => ({
    attribute: document.documentElement.getAttribute("data-theme"),
    background: getComputedStyle(document.body).backgroundColor,
    scheme: getComputedStyle(document.documentElement).colorScheme,
  }));

const DARK = { attribute: "dark", background: "rgb(8, 9, 12)", scheme: "dark" };
const LIGHT = { attribute: "light", background: "rgb(247, 248, 250)", scheme: "light" };

/** Serious and critical problems, each with the element that causes it. */
async function violations(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => "axe" in window))) await page.evaluate(AXE);
  const results = await page.evaluate(async () => {
    // Plugin panels are third-party pages in their own sandbox.
    const { axe } = window as unknown as {
      axe: { run: (context: object, options: object) => Promise<AxeResults> };
    };
    return axe.run({ exclude: ["iframe"] }, { resultTypes: ["violations"], iframes: false });
  });
  return results.violations
    .filter((item) => item.impact === "serious" || item.impact === "critical")
    .flatMap((item) =>
      item.nodes.map((node) => `${item.id}: ${node.target.join(" ")} ${node.html.slice(0, 160)}`)
    );
}

describe.skipIf(!SMOKE_ENABLED)("Power tools", () => {
  it("opens, filters, navigates and closes the command palette by keyboard", async () => {
    const { page, errors } = await open("palette");
    const composer = page.locator("#chat-message");
    await composer.focus();
    await page.keyboard.press("Control+k");
    const input = palette(page).getByRole("combobox");
    await input.waitFor();
    expect(await input.evaluate((node) => node === document.activeElement)).toBe(true);

    // The active option follows the arrow keys and wraps, while focus stays put.
    const activeOption = async () => {
      const id = await input.getAttribute("aria-activedescendant");
      return page.locator(`[id="${id}"]`).getAttribute("data-command");
    };
    const first = await activeOption();
    await page.keyboard.press("ArrowDown");
    expect(await activeOption()).not.toBe(first);
    await page.keyboard.press("ArrowUp");
    expect(await activeOption()).toBe(first);
    await page.keyboard.press("ArrowUp");
    expect(await activeOption()).toBe("theme:system");
    expect(await palette(page).locator('[aria-selected="true"]').count()).toBe(1);

    // Tab cannot leave the dialog.
    for (let i = 0; i < 4; i += 1) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog")))).toBe(true);

    await input.fill("zzzz");
    await palette(page).getByText("Nothing matches “zzzz”.").waitFor();
    await page.keyboard.press("Enter");
    await palette(page).waitFor({ state: "visible" });

    // Escape and a second Ctrl+K both close it and give focus back.
    await page.keyboard.press("Escape");
    await palette(page).waitFor({ state: "detached" });
    expect(await focusedId(page)).toBe("chat-message");
    await page.keyboard.press("Control+k");
    await palette(page).waitFor();
    await page.keyboard.press("Control+k");
    await palette(page).waitFor({ state: "detached" });

    // Enter opens the best match, and focus lands on the new page's title.
    await page.keyboard.press("Control+k");
    await palette(page).getByRole("combobox").fill("audit");
    await page.keyboard.press("Enter");
    await expect.poll(() => activeView(page)).toBe("activity/audit");
    expect(await focusedId(page)).toBe("page-title");
    expect(await page.locator("#page-title").innerText()).toContain("Activity");

    // A risky command only opens its confirmation.
    await page.getByRole("button", { name: "Search commands" }).click();
    await palette(page).getByRole("combobox").fill("sign out");
    await page.keyboard.press("Enter");
    await confirmDialog(page, "Sign out?", "Cancel");
    expect(await page.locator("#gateway-token").count()).toBe(0);
    await page.keyboard.press("Control+k");
    await palette(page).getByRole("combobox").fill("observer");
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("dialog", { name: "Apply “Observer”?" });
    await confirm.locator("[data-posture-changes] li").first().waitFor();
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "detached" });
    await gotoRoute(page, "settings/capabilities");
    await page.getByText("Current: Locked down").waitFor();

    await page.keyboard.press("Control+k");
    await palette(page).getByRole("combobox").fill("verify");
    await page.keyboard.press("Enter");
    await page.getByText("Audit chain verified", { exact: false }).waitFor();
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it("runs shortcuts when nothing is being typed, and never otherwise", async () => {
    const { page, port, errors } = await open("shortcuts");
    const composer = page.locator("#chat-message");

    // Typed into the composer, every shortcut key is just text.
    await composer.focus();
    await page.keyboard.type("/?jkgagl");
    expect(await composer.inputValue()).toBe("/?jkgagl");
    expect(await activeView(page)).toBe("chat/conversation");
    expect(await page.locator("dialog[open]").count()).toBe(0);
    await composer.fill("");

    const leaveField = () =>
      page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await leaveField();
    const chords = { a: "activity/approvals", u: "automate/schedules", l: "library/sources", s: "settings/capabilities", c: "chat/conversation" };
    for (const [key, view] of Object.entries(chords)) {
      await page.keyboard.press("g");
      await page.keyboard.press(key);
      await expect.poll(() => activeView(page)).toBe(view);
      expect(await focusedId(page)).toBe("page-title");
    }

    await gotoRoute(page, "automate/schedules");
    // Selects and number fields count as typing too.
    await page.getByLabel("How often").focus();
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    expect(await activeView(page)).toBe("automate/schedules");
    await leaveField();

    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await help.waitFor();
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    expect(await activeView(page)).toBe("automate/schedules");
    await page.keyboard.press("Escape");
    await help.waitFor({ state: "detached" });

    await page.keyboard.press("/");
    await expect.poll(() => focusedId(page)).toBe("chat-message");
    expect(await composer.inputValue()).toBe("");
    const before = page.url();
    await page.keyboard.press("Control+Shift+O");
    await expect.poll(() => page.url()).not.toBe(before);
    await expect.poll(() => focusedId(page)).toBe("chat-message");

    // J and K move through audit rows, starting from anywhere on the page.
    const rpc = await connectSmokeRpc(port, TOKEN);
    await rpc("settings.setCapability", { key: "filesystem.readWorkspace", enabled: true });
    await rpc("settings.setCapability", { key: "filesystem.readWorkspace", enabled: false });
    rpc.close();
    await gotoRoute(page, "activity/audit");
    await page.locator("[data-audit-scroll] tbody tr").nth(1).waitFor();
    const row = () =>
      page.evaluate(() => {
        const rows = [...document.querySelectorAll("[data-audit-scroll] tbody tr")];
        return rows.indexOf(document.activeElement as Element);
      });
    await page.keyboard.press("j");
    expect(await row()).toBe(0);
    await page.keyboard.press("j");
    expect(await row()).toBe(1);
    await page.keyboard.press("k");
    expect(await row()).toBe(0);
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it("moves through approvals with J and K, but answers only from a focused button", async () => {
    const workspace = smoke.workspace("queue");
    const gateway = await smoke.gateway({
      workspaceRoot: workspace,
      approvalTimeoutMs: 30_000,
      provider: {
        id: "queue-provider",
        complete: async (req) =>
          req.messages.at(-1)?.role === "tool"
            ? { content: "Done.", toolCalls: [] }
            : {
                content: "",
                toolCalls: [{ id: "tc-1", name: "fs_read", arguments: { path: "notes.txt" } }],
              },
      },
    });
    fs.writeFileSync(path.join(workspace, "notes.txt"), "hello\n");
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });
    const turns = ["one", "two"].map((sessionId) =>
      rpc("agent.prompt", { sessionId, prompt: "Read notes.txt" }).catch(() => undefined)
    );
    const page = await smoke.servedPage(gateway.port);
    await waitForConnection(page, "online");
    await dismissWizardIfOpen(page);
    await gotoRoute(page, "activity/approvals");
    const cards = page.locator("#approval-inbox [data-approval]");
    await cards.nth(1).waitFor();
    const focused = () =>
      cards.evaluateAll((nodes) => nodes.indexOf(document.activeElement as HTMLElement));
    await page.keyboard.press("j");
    expect(await focused()).toBe(0);
    await page.keyboard.press("j");
    expect(await focused()).toBe(1);
    await page.keyboard.press("k");
    expect(await focused()).toBe(0);
    for (const key of ["a", "y", "Enter", "Space"]) await page.keyboard.press(key);
    const pending = page.locator('#approval-inbox [data-approval-state="pending"]');
    expect(await pending.count()).toBe(2);
    // The deliberate route: Tab to the button, then press it.
    await cards.first().getByRole("button", { name: "Deny" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => pending.count()).toBe(1);
    await cards.nth(1).getByRole("button", { name: "Deny" }).click();
    await Promise.all(turns);
    rpc.close();
  }, 60_000);

  it("switches and remembers the theme, without a flash or a policy violation", async () => {
    const { page, errors } = await open("theme", async (fresh) => {
      await fresh.emulateMedia({ colorScheme: "light" });
      // Records the theme at the first moment there is anything to paint.
      await fresh.addInitScript(() => {
        new MutationObserver((_changes, observer) => {
          if (!document.body) return;
          (window as unknown as { firstTheme: string | null }).firstTheme =
            document.documentElement.getAttribute("data-theme");
          observer.disconnect();
        }).observe(document, { childList: true, subtree: true });
      });
    });
    const firstTheme = () =>
      page.evaluate(() => (window as unknown as { firstTheme: string | null }).firstTheme);

    // Nothing is saved, so the system decides, and keeps deciding.
    expect(await firstTheme()).toBe("light");
    expect(await themeOf(page)).toEqual(LIGHT);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => themeOf(page)).toEqual(DARK);

    const choice = (name: string) =>
      page.getByRole("complementary").getByRole("radio", { name, exact: true });
    await choice("Light").click();
    expect(await themeOf(page)).toEqual(LIGHT);
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await firstTheme()).toBe("light");
    await waitForConnection(page, "online");
    expect(await themeOf(page)).toEqual(LIGHT);
    expect(await choice("Light").getAttribute("aria-checked")).toBe("true");

    await page.keyboard.press("Control+k");
    await palette(page).getByRole("combobox").fill("dark theme");
    await page.keyboard.press("Enter");
    expect(await themeOf(page)).toEqual(DARK);
    await page.emulateMedia({ colorScheme: "light" });
    expect(await themeOf(page)).toEqual(DARK);
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await firstTheme()).toBe("dark");
    await waitForConnection(page, "online");

    // Small screens have no rail, so Settings offers the same choice.
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoRoute(page, "settings/connection");
    await page.locator("#appearance").getByRole("radio", { name: "System" }).click();
    expect(await themeOf(page)).toEqual(LIGHT);
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it("manages agents and routes, with keyboard tabs and a focus-trapping dialog", async () => {
    const { page, port, errors } = await open("agents");
    const rpc = await connectSmokeRpc(port, TOKEN);
    await gotoRoute(page, "settings/agents");
    const panel = page.locator("#agents");

    const tab = (name: string) => panel.getByRole("tab", { name });
    await tab("Profiles").focus();
    await page.keyboard.press("ArrowRight");
    expect(await tab("Routing rules").getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("End");
    expect(await tab("Messages").getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("ArrowRight");
    expect(await tab("Profiles").getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("End");
    await page.keyboard.press("Home");
    expect(await tab("Profiles").evaluate((node) => node === document.activeElement)).toBe(true);
    const panelId = await tab("Profiles").getAttribute("aria-controls");
    expect(await page.locator(`[id="${panelId}"]`).getAttribute("role")).toBe("tabpanel");

    const create = panel.getByRole("button", { name: "New agent" });
    await create.focus();
    await page.keyboard.press("Enter");
    let dialog = page.getByRole("dialog", { name: "New agent" });
    await dialog.getByLabel("Name", { exact: true }).fill("Release helper");
    expect(await dialog.getByLabel("ID", { exact: true }).inputValue()).toBe("release-helper");
    for (let i = 0; i < 14; i += 1) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest("dialog")))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await create.evaluate((node) => node === document.activeElement)).toBe(true);

    await create.click();
    await dialog.getByLabel("Name", { exact: true }).fill("Release helper");
    await dialog.getByLabel("Description").fill("Writes release notes.");
    await dialog.getByLabel("Instructions").fill("Write short release notes.");
    await dialog.getByLabel("Skills").fill("Not A Skill");
    await dialog.getByRole("button", { name: "Create agent" }).click();
    // A refusal keeps the form open and says why.
    await dialog.getByRole("alert").waitFor();
    await dialog.getByLabel("Skills").fill("release-notes");
    await dialog.getByText("Permissions", { exact: false }).first().click();
    await dialog.getByLabel("Read workspace files").selectOption("ask");
    await dialog.getByRole("button", { name: "Create agent" }).click();
    await dialog.waitFor({ state: "detached" });
    const card = panel.locator('[data-agent-id="release-helper"]');
    await card.waitFor();
    expect(await card.locator("[data-agent-grants]").innerText()).toBe("Read workspace files (ask)");

    // Editing one field leaves the rest of the profile alone.
    await card.getByRole("button", { name: "Edit Release helper" }).click();
    dialog = page.getByRole("dialog", { name: "Edit Release helper" });
    await dialog.getByLabel("Description").fill("Writes and checks release notes.");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await card.getByText("Writes and checks release notes.").waitFor();
    const { agents } = (await rpc("agents.list")) as {
      agents: Array<{ id: string; systemPrompt: string; capabilities: Record<string, object> }>;
    };
    expect(agents.find((agent) => agent.id === "release-helper")).toMatchObject({
      systemPrompt: "Write short release notes.",
      skills: ["release-notes"],
      capabilities: { "filesystem.readWorkspace": { enabled: true, approval: "ask" } },
    });

    await tab("Routing rules").click();
    // A rule added elsewhere after this page loaded must survive the save.
    await rpc("agents.routes.set", {
      rules: [{ id: "elsewhere", priority: 50, match: { default: true }, targetAgentId: "release-helper" }],
    });
    await panel.getByRole("button", { name: "New rule" }).click();
    dialog = page.getByRole("dialog", { name: "New routing rule" });
    await dialog.getByLabel("Rule ID").fill("releases");
    await dialog.getByLabel("Topic").fill("release");
    expect(await dialog.getByRole("button", { name: "Create rule" }).isDisabled()).toBe(true);
    await dialog.getByLabel("Send to").selectOption({ label: "Release helper" });
    await dialog.getByRole("button", { name: "Create rule" }).click();
    await dialog.waitFor({ state: "detached" });
    const rule = panel.locator('[data-route-id="releases"]');
    await rule.getByText("When topic is “release” → Release helper").waitFor();
    await panel.locator('[data-route-id="elsewhere"]').waitFor();

    await rule.getByRole("button", { name: "Delete rule releases" }).click();
    await confirmDialog(page, "Delete this routing rule?", "Cancel");
    expect(await rule.count()).toBe(1);
    await rule.getByRole("button", { name: "Delete rule releases" }).click();
    await confirmDialog(page, "Delete this routing rule?", "Delete rule");
    await rule.waitFor({ state: "detached" });

    await tab("Profiles").click();
    await card.getByRole("button", { name: "Delete Release helper" }).click();
    await page.getByText("1 routing rule still sends messages to it", { exact: false }).waitFor();
    await confirmDialog(page, "Delete Release helper?", "Delete agent");
    await card.waitFor({ state: "detached" });
    rpc.close();
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it("generates workflow fields, and explains schedules in plain language", async () => {
    const { page, workspace, port, errors } = await open("automate");
    fs.writeFileSync(path.join(workspace, "greet.vanta.yaml"), WORKFLOW);
    await gotoRoute(page, "automate/workflows");
    const panel = page.locator("#workflows");
    await panel.getByRole("button", { name: "Refresh" }).click();
    await panel.locator('[data-workflow-path="greet.vanta.yaml"]').click();
    const field = (name: string) => panel.locator(`[data-workflow-field="${name}"]`);
    await field("message").getByText("What to say.").waitFor();
    await field("times").getByText("Uses 2 if left empty.").waitFor();
    const run = panel.getByRole("button", { name: "Run", exact: true });
    expect(await run.isDisabled()).toBe(true);
    await field("message").locator("input").fill("hello");
    await field("times").locator("input").fill("5");
    await field("loud").locator("select").selectOption({ label: "Yes" });

    await panel.getByRole("button", { name: "Edit as JSON" }).click();
    const json = panel.locator('[data-workflow-inputs="json"]');
    expect(JSON.parse(await json.inputValue())).toEqual({ message: "hello", times: 5, loud: true });
    await json.fill('{"message": "edited"}');
    await panel.getByRole("button", { name: "Use form fields" }).click();
    expect(await field("message").locator("input").inputValue()).toBe("edited");
    // A failed check must not take the fields away.
    await field("message").locator("input").fill("");
    await panel.getByRole("button", { name: "Validate" }).click();
    await panel.getByText("Missing required input", { exact: false }).waitFor();
    await field("message").locator("input").fill("hello");
    await run.click();
    await panel.locator("[data-workflow-run]").first().waitFor();

    const rpc = await connectSmokeRpc(port, TOKEN);
    await rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    rpc.close();
    await gotoRoute(page, "automate/schedules");
    const schedules = page.locator("#scheduler");
    const preview = schedules.locator("[data-cron-preview]");
    expect(await preview.innerText()).toBe("Every day at 02:00 (UTC)");
    await schedules.getByLabel("How often").selectOption({ label: "Weekdays at 09:00" });
    expect(await preview.innerText()).toBe("Monday to Friday at 09:00 (UTC)");
    await schedules.getByLabel("Cron expression").fill("0 25 * * *");
    await schedules.getByText("“25” is not a valid hour.").waitFor();
    await schedules.getByLabel("Name").fill("Digest");
    await schedules.getByLabel("Prompt").fill("Summarize the day.");
    const create = schedules.getByRole("button", { name: "Create schedule" });
    expect(await create.isDisabled()).toBe(true);
    await schedules.getByLabel("Cron expression").fill("0 9 * * 1-5");
    await create.click();
    const job = schedules.locator("[data-cron-job]").first();
    expect(await job.locator("[data-cron-text]").innerText()).toBe("Monday to Friday at 09:00 (UTC)");
    // The time comes from the gateway's own timer.
    const next = await job.locator("[data-cron-next] time").getAttribute("datetime");
    expect(next).toMatch(/T09:00:00/);
    await job.getByRole("button", { name: "Pause Digest" }).click();
    await job.locator("[data-cron-next]").waitFor({ state: "detached" });
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it("verifies and imports a signed skill, and explains each refusal", async () => {
    const { page, workspace, errors } = await open("signed");
    const library = path.join(workspace, "library");
    const skill = path.join(library, "release-notes");
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(
      path.join(skill, "SKILL.md"),
      "---\nname: release-notes\ndescription: Writes release notes.\nversion: 1.0.0\n---\n\nWrite them.\n"
    );
    const payload: SignedIndexPayload = {
      version: 1,
      indexId: "example-index",
      publishedAt: "2026-01-01T00:00:00.000Z",
      entries: [
        {
          id: "release-notes",
          kind: "skill",
          version: "1.0.0",
          sha256: digestSkillDirectory(skill),
          declaredCapabilities: [],
          relativePath: "release-notes",
          metadata: {},
        },
      ],
    };
    const pair = generateIndexKeyPair("example-key");
    const envelope = JSON.stringify(signIndex(payload, pair.keyId, pair.privateKeyPem));

    await gotoRoute(page, "library/indexes");
    const panel = page.locator("#indexes");
    await panel.getByRole("tab", { name: "Verify & import" }).click();
    const text = panel.getByLabel("Signed index (JSON)");
    const verify = panel.getByRole("button", { name: "Verify index" });
    const problem = panel.getByRole("alert");
    await text.fill("not json");
    await verify.click();
    await problem.getByText("This is not valid JSON").waitFor();
    await text.fill(envelope);
    await verify.click();
    await problem.getByText("signed with a key you have not trusted", { exact: false }).waitFor();

    await panel.getByRole("tab", { name: "Trusted keys" }).click();
    await panel.getByLabel("Key ID").fill(pair.keyId);
    await panel.getByLabel("Public key (PEM)").fill(pair.publicKeyPem);
    await panel.getByRole("button", { name: "Trust key" }).click();
    await confirmDialog(page, "Trust this key?", "Trust key");
    await panel.locator('[data-index-key="example-key"]').waitFor();

    await panel.getByRole("tab", { name: "Verify & import" }).click();
    await text.fill(envelope);
    await verify.click();
    await panel.locator("[data-index-verified]").waitFor();
    await panel.getByLabel("Library folder").fill(library);
    const preview = panel.getByRole("button", { name: "Preview import" });
    const install = panel.getByRole("button", { name: "Import", exact: true });
    expect(await install.isDisabled()).toBe(true);
    await preview.click();
    await panel.locator('[data-import-report="preview"]').getByText("Ready to import").waitFor();
    expect(fs.existsSync(path.join(workspace, "skills/release-notes"))).toBe(false);
    await install.click();
    await confirmDialog(page, "Import 1 skill?", "Import");
    await panel.locator('[data-import-report="done"]').getByText("Imported").waitFor();
    expect(fs.existsSync(path.join(workspace, "skills/release-notes/SKILL.md"))).toBe(true);

    await preview.click();
    await problem.getByText("already installed", { exact: false }).waitFor();
    fs.appendFileSync(path.join(skill, "SKILL.md"), "Changed after signing.\n");
    await preview.click();
    await problem.getByText("The skill files differ from the signed index").waitFor();

    await panel.getByRole("tab", { name: "Trusted keys" }).click();
    await panel.getByRole("button", { name: "Revoke example-key" }).click();
    await confirmDialog(page, "Revoke this key?", "Revoke key");
    await panel.locator('[data-index-key="example-key"]').getByText("revoked").waitFor();
    expect(errors).toEqual({ page: [], console: [] });
  }, 60_000);

  it.each(["dark", "light"] as const)(
    "has no serious accessibility problem in any view, in the %s theme",
    async (theme) => {
      const { page, workspace, port } = await open(`axe-${theme}`, (fresh) =>
        // Transitions would let axe measure colours halfway through a change.
        fresh.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
      );
      fs.writeFileSync(path.join(workspace, "greet.vanta.yaml"), WORKFLOW);
      const rpc = await connectSmokeRpc(port, TOKEN);
      for (const key of ["scheduler.cronWrite", "filesystem.writeWorkspace"]) {
        await rpc("settings.setCapability", { key, enabled: true, approval: "allow" });
      }
      await rpc("agent.prompt", { sessionId: "axe", prompt: "Say hello" });
      await rpc("agents.create", {
        id: "helper",
        name: "Helper",
        description: "Helps.",
        systemPrompt: "Help.",
      });
      await rpc("agents.routes.set", {
        rules: [{ id: "all", priority: 1, match: { default: true }, targetAgentId: "helper" }],
      });
      await rpc("sources.ingest", { title: "Example rule", text: "Keep records for five years." });
      for (const [name, regulatoryMode] of [["Nightly", true], ["Morning", false]] as const) {
        await rpc("cron.create", {
          name,
          cronExpr: "0 2 * * *",
          prompt: "Summarize.",
          targetChannel: "web",
          regulatoryMode,
        });
      }
      await rpc("workflows.run", { path: "greet.vanta.yaml", inputs: { message: "hi" } });
      const pair = generateIndexKeyPair("example-key");
      await rpc("index.keys.add", { keyId: pair.keyId, publicKeyPem: pair.publicKeyPem });
      rpc.close();
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForConnection(page, "online");
      await dismissWizardIfOpen(page);

      const found: Record<string, string[]> = {};
      const audit = async (name: string): Promise<void> => {
        const problems = await violations(page);
        if (problems.length > 0) found[name] = problems;
      };
      for (const view of VIEWS) {
        await gotoRoute(page, view);
        await page.locator('main [role="status"][aria-label^="Loading"]').waitFor({ state: "detached" });
        expect(await page.locator("h1").count(), view).toBe(1);
        await audit(view);
        // Every tab of every panel, not only the first.
        const tabs = page.locator('main [role="tab"][aria-selected="false"]');
        for (const name of await tabs.allInnerTexts()) {
          await page.locator("main").getByRole("tab", { name, exact: true }).first().click();
          await audit(`${view} › ${name}`);
        }
      }
      await gotoRoute(page, "automate/workflows");
      await page.locator('[data-workflow-path="greet.vanta.yaml"]').click();
      await page.locator("[data-workflow-field]").first().waitFor();
      await audit("workflow fields");

      await gotoRoute(page, "settings/agents");
      await page.getByRole("button", { name: "Edit Helper" }).click();
      await audit("agent editor");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Delete Helper" }).click();
      await audit("confirmation");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+k");
      await palette(page).waitFor();
      await audit("palette");
      await page.keyboard.press("Escape");
      await page.keyboard.press("?");
      await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
      await audit("shortcut help");
      await page.keyboard.press("Escape");
      await gotoRoute(page, "settings/connection");
      await page.locator("#connection").getByRole("button", { name: /setup/i }).click();
      await page.getByRole("dialog", { name: "Setup Wizard" }).waitFor();
      await audit("onboarding");
      await page.getByRole("button", { name: "Dismiss setup wizard" }).click();
      await page.getByRole("button", { name: "Sign out", exact: true }).click();
      await page.locator("#gateway-token").waitFor();
      await audit("connection screen");
      expect(found).toEqual({});
    },
    90_000
  );

  it("fits 390px and 200% zoom, with dialogs open", async () => {
    const { page } = await open("narrow");
    // 1280px at 200% zoom leaves 640 CSS pixels.
    for (const width of [390, 640]) {
      await page.setViewportSize({ width, height: 700 });
      const fits = () =>
        page.evaluate(() => {
          const limit = document.documentElement.clientWidth + 1;
          return (
            document.documentElement.scrollWidth <= limit &&
            document.querySelector("header")!.scrollWidth <= limit &&
            [...document.querySelectorAll("dialog[open]")].every(
              (node) => node.getBoundingClientRect().right <= limit && node.scrollWidth <= node.clientWidth + 1
            )
          );
        });
      for (const view of VIEWS) {
        await gotoRoute(page, view);
        expect(await fits(), `${view} at ${width}`).toBe(true);
      }
      await gotoRoute(page, "settings/agents");
      await page.getByRole("button", { name: "New agent" }).click();
      expect(await fits(), `agent editor at ${width}`).toBe(true);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Search commands" }).click();
      expect(await fits(), `palette at ${width}`).toBe(true);
      await page.keyboard.press("Escape");
    }
  }, 60_000);
});
