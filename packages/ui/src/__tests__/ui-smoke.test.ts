import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  digestSkillDirectory,
  generateIndexKeyPair,
  signIndex,
  type SignedIndexPayload,
} from "@vanta-prime/skills";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  confirmDialog,
  connectSmokeRpc,
  dismissWizardIfOpen,
  gotoRoute,
  setPermission,
  signIn,
  submitToken,
  waitForConnection,
} from "./smokeHarness.js";

const SAMPLE = "VANTA UI SMOKE: alpha-4471";
const FINAL_OUTPUT = "UI SMOKE READ OK";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

describe.skipIf(!SMOKE_ENABLED)("Operator Console smoke", () => {
  it("gates fs_read with an approval card, verifies the audit chain, and signs out cleanly", async () => {
    const workspace = smoke.workspace("smoke");
    fs.writeFileSync(path.join(workspace, "notes.txt"), `${SAMPLE}\nsecond line\n`);

    let call = 0;
    let toolOutput = "";
    const provider: LlmProvider = {
      id: "ui-smoke-provider",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              { id: "tc-ui-smoke", name: "fs_read", arguments: { path: "notes.txt" } },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        if (last.role === "tool") toolOutput = last.content;
        return { content: toolOutput.includes(SAMPLE) ? FINAL_OUTPUT : "missing", toolCalls: [] };
      },
    };

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider,
      model: "ui-smoke-model",
    });

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);

    await page.locator("#gateway-token").waitFor({ state: "visible", timeout: 10000 });
    expect(await page.locator("#gateway-token").inputValue()).toBe("");
    expect(await page.evaluate(() => window.localStorage.getItem("vp_gateway_token"))).toBeNull();
    expect(await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))).toBeNull();

    await page.evaluate(() => {
      window.localStorage.setItem("vp_gateway_token", "legacy-local-token");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#gateway-token").waitFor({ state: "visible", timeout: 10000 });
    expect(await page.evaluate(() => window.localStorage.getItem("vp_gateway_token"))).toBeNull();

    await submitToken(page);
    await waitForConnection(page, "online");
    expect(await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))).toBe(TOKEN);
    expect(await page.evaluate(() => window.localStorage.getItem("vp_gateway_token"))).toBeNull();
    await dismissWizardIfOpen(page);

    expect(new URL(page.url()).hash).toMatch(/^#\/chat\/sess_/);
    await gotoRoute(page, "settings/capabilities");
    await setPermission(page, "Read workspace files", "Allow");
    await setPermission(page, "Read workspace files", "Ask me");
    await gotoRoute(page, "activity/audit");
    await expect
      .poll(() => page.getByText("SETTINGS_CHANGED", { exact: false }).count())
      .toBeGreaterThanOrEqual(2);

    await gotoRoute(page, "chat");
    await page.getByPlaceholder("Give Vanta Prime a task…").fill("Read notes.txt");
    await page.getByRole("button", { name: "Send", exact: true }).click();

    const pending = page.locator("#stream [data-approval]");
    await pending.waitFor({ state: "visible", timeout: 10000 });
    expect(await page.locator("#chat-message").evaluate((node) => {
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    const currentRoute = new URL(page.url()).hash.slice(2);
    await page.getByRole("button", { name: "New session" }).click();
    await page.locator("#approval-banner").waitFor({ state: "visible" });
    expect(await page.locator("#chat-message").evaluate((node) => {
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    await gotoRoute(page, currentRoute);
    await pending.waitFor({ state: "visible" });
    const pendingText = await pending.innerText();
    expect(pendingText).toContain("The agent wants to read notes.txt.");
    expect(pendingText).toContain("fs_read");
    expect(pendingText).toContain("notes.txt");
    expect(pendingText).toContain("filesystem.readWorkspace");
    expect(pendingText.toLowerCase()).toContain("medium risk");
    expect(await page.getByText(FINAL_OUTPUT, { exact: false }).count()).toBe(0);

    await page.getByRole("button", { name: "Approve once", exact: true }).click();
    await pending.waitFor({ state: "detached", timeout: 10000 });
    await page.getByText(FINAL_OUTPUT, { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByText("PASS", { exact: true }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    // Each side of the turn renders exactly once, oldest first.
    const roles = page.locator("#stream [data-message-role]");
    expect(await page.locator('#stream [data-message-role="user"]').count()).toBe(1);
    expect(await page.locator("#stream").getByText(FINAL_OUTPUT).count()).toBe(1);
    expect(await roles.first().innerText()).toMatch(/^You/);
    expect(await roles.last().innerText()).toContain(FINAL_OUTPUT);
    const step = page.locator('#stream [data-tool-step="fs_read"]');
    expect(await step.getAttribute("data-state")).toBe("completed");
    expect(await step.innerText()).toMatch(/Read notes\.txt[\s\S]*approved/);

    await gotoRoute(page, "activity/audit");
    await page.getByText("APPROVAL_GRANTED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByText("APPROVAL_REQUIRED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(toolOutput).toContain(SAMPLE);

    const chain = page.locator('[data-audit-chain="verified"]');
    await chain.waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Re-verify chain" }).click();
    await expect.poll(() => chain.innerText()).toMatch(/^Verified · 8 events\s+Last checked/);

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.locator("#gateway-token").waitFor({ state: "visible", timeout: 10000 });
    expect(await page.locator("#gateway-token").inputValue()).toBe("");
    expect(await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))).toBeNull();
    expect(await page.evaluate(() => window.localStorage.getItem("vp_gateway_token"))).toBeNull();
    await page.getByText("Connect to gateway", { exact: true }).waitFor({ state: "visible" });
    await expect.poll(() => page.getByRole("button", { name: "Sign out" }).count()).toBe(0);
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("walks the onboarding wizard through provider setup, posture, and source skip", async () => {
    const workspace = smoke.workspace("wizard");
    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
    });

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);

    await submitToken(page);
    await waitForConnection(page, "online");

    const wizard = page.getByRole("dialog", { name: "Setup Wizard" });
    await wizard.waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#wizard-provider-kind").selectOption("mock");
    await page.locator("#wizard-provider-id").fill("wizard-mock");
    await page.locator("#wizard-provider-label").fill("Wizard mock");
    await page.locator("#wizard-provider-model").fill("wizard-mock-model");
    await page.locator("#wizard-provider-api-key-ref").fill("none");
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.locator('[data-provider-test="ok"]').waitFor({ state: "attached", timeout: 10000 });
    await page.getByRole("button", { name: "Save and continue" }).click();

    await page.getByRole("radio", { name: "Observer" }).check();
    const observer = page.locator('[data-wizard-preset="observer"]');
    expect(await observer.innerText()).toContain(
      "Asks you first: The agent can read files in your workspace folder."
    );
    expect(await observer.innerText()).toContain("Read workspace files: Off → Ask me");
    await page.getByRole("button", { name: "Apply and continue" }).click();

    await page.getByRole("button", { name: "Skip for now" }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Skip for now" }).click();
    await wizard.waitFor({ state: "hidden", timeout: 10000 });

    await page.getByText("Setup skipped for now", { exact: false }).waitFor({ state: "visible" });
    expect(await page.getByText("Setup is complete", { exact: false }).count()).toBe(0);

    await gotoRoute(page, "settings/capabilities");
    const readMode = page.locator('[data-capability="filesystem.readWorkspace"]');
    await expect.poll(() => readMode.getAttribute("data-mode")).toBe("ask");
    expect(await page.getByText("1 of 17 on", { exact: false }).count()).toBeGreaterThan(0);
    await gotoRoute(page, "activity/audit");
    await page.getByText("SETTINGS_CHANGED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await gotoRoute(page, "chat");

    await page.getByRole("button", { name: "Setup Wizard" }).click();
    await wizard.waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Dismiss setup wizard" }).click();
    await wizard.waitFor({ state: "hidden", timeout: 10000 });
    await page.getByPlaceholder("Give Vanta Prime a task…").waitFor({
      state: "visible",
      timeout: 5000,
    });
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("creates and switches sessions, reloads transcripts, searches, and renders streaming tokens", async () => {
    const workspace = smoke.workspace("sessions");
    const provider: LlmProvider = {
      id: "ui-session-provider",
      async complete(req) {
        const last = req.messages[req.messages.length - 1];
        const prompt = last?.role === "user" ? last.content : "";
        if (prompt.includes("STREAMTEST")) {
          req.onTextDelta?.("STREAM-");
          await new Promise((resolve) => setTimeout(resolve, 400));
          req.onTextDelta?.("PARTIAL");
          await new Promise((resolve) => setTimeout(resolve, 400));
          return { content: "STREAM-PARTIAL-DONE", toolCalls: [] };
        }
        if (prompt.includes("HANGTEST")) {
          req.onTextDelta?.("HANGING");
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 15_000);
            req.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
          return { content: "should-not-finish", toolCalls: [] };
        }
        const content = `echo:${prompt}`;
        req.onTextDelta?.(content);
        return { content, toolCalls: [] };
      },
    };

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider,
      model: "ui-session-model",
    });

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);

    await signIn(page);

    await page.getByRole("button", { name: "New session" }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByPlaceholder("Give Vanta Prime a task…").fill("alpha session unique-aaa");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText("echo:alpha session unique-aaa", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    const firstSessionId = await page.evaluate(() =>
      window.localStorage.getItem("vp_active_session")
    );
    expect(firstSessionId).toBeTruthy();

    await page.getByRole("button", { name: "New session" }).click();
    await page.getByPlaceholder("Give Vanta Prime a task…").fill("beta session unique-bbb");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText("echo:beta session unique-bbb", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    await page.locator(`[data-session-id="${firstSessionId}"]`).click();
    const stream = page.locator("#stream");
    await stream.getByText("echo:alpha session unique-aaa", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(await stream.getByText("echo:beta session unique-bbb", { exact: false }).count()).toBe(0);

    await page.locator("#session-search").fill("unique-bbb");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const results = page.getByLabel("Session search results");
    await results.waitFor({ state: "visible", timeout: 10000 });
    await results.getByRole("button").first().click();
    await stream.getByText("echo:beta session unique-bbb", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForConnection(page, "online");
    await dismissWizardIfOpen(page);
    await page.locator("#stream").getByText("echo:beta session unique-bbb", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    await page.getByPlaceholder("Give Vanta Prime a task…").fill("STREAMTEST please");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByLabel("Streaming assistant response").waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByText("STREAM-", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.locator("#stream").getByRole("button", { name: /Stop/i }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    await page.getByText("STREAM-PARTIAL-DONE", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByLabel("Streaming assistant response").waitFor({
      state: "hidden",
      timeout: 10000,
    });

    await page.getByPlaceholder("Give Vanta Prime a task…").fill("HANGTEST please");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText("HANGING", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.locator("#stream").getByRole("button", { name: /Stop/i }).click();
    await page.getByText("Turn cancelled.", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    expect(errors.page).toEqual([]);
  }, 90_000);

  it("renders labelled navigation, grouped capabilities, a pinned write preview, and a narrow layout", async () => {
    const workspace = smoke.workspace("polish");
    const originalDraft = "original draft before snapshot restore\n";
    fs.writeFileSync(path.join(workspace, "draft.txt"), originalDraft);
    const writeBody = "VANTA UI WRITE PREVIEW\nsecond preview line\n";
    let call = 0;
    const provider: LlmProvider = {
      id: "ui-polish-provider",
      async complete(req) {
        if (call++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc-ui-write",
                name: "fs_write",
                arguments: { path: "draft.txt", content: writeBody },
              },
            ],
          };
        }
        const last = req.messages[req.messages.length - 1];
        return {
          content: last?.role === "tool" ? "UI WRITE OK" : "missing",
          toolCalls: [],
        };
      },
    };

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider,
      model: "ui-polish-model",
      approvalTimeoutMs: 15000,
    });

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);

    await signIn(page);

    const rail = page.getByRole("navigation", { name: "Console areas" });
    const areas: Record<string, string[]> = {
      Activity: ["Approvals", "Audit", "Improvements", "Traces", "Recovery"],
      Automate: ["Schedules", "Workflows & VCS", "Persistent run", "Subagents"],
      Library: ["Sources", "Skills", "Signed index", "Plugins"],
      Settings: ["Permissions", "Providers & media", "Agents & routing", "Channels", "Connection"],
    };
    const panels: Record<string, string> = {
      Audit: "#audit",
      Improvements: "#improve",
      Traces: "#observe",
      Recovery: "#snapshots",
      Schedules: "#scheduler, #history",
      "Workflows & VCS": "#workflows",
      "Persistent run": "#persistent",
      Subagents: "#subagents",
      Sources: "#sources",
      Skills: "#skills",
      "Signed index": "#indexes",
      Plugins: "#plugins",
      "Agents & routing": "#agents",
      Permissions: "#capabilities",
      "Providers & media": "#providers",
      Channels: "#channels",
      Connection: "#connection",
    };
    for (const [area, views] of Object.entries(areas)) {
      await rail.getByRole("link", { name: area }).click();
      expect(
        await rail.getByRole("link", { name: area }).getAttribute("aria-current")
      ).toBe("page");
      const tabs = page.getByRole("navigation", { name: `${area} views` });
      for (const view of views) {
        await tabs.getByRole("link", { name: view }).click();
        await expect
          .poll(() => tabs.getByRole("link", { name: view }).getAttribute("aria-current"))
          .toBe("page");
        const selector = panels[view];
        for (const id of selector?.split(", ") ?? []) {
          await page.locator(id).waitFor({ state: "visible", timeout: 5000 });
        }
      }
    }

    // Back, forward and reload keep the view and the rail in step.
    const currentArea = () => rail.locator('[aria-current="page"]').innerText();
    await gotoRoute(page, "activity/audit");
    await gotoRoute(page, "library/plugins");
    expect(await page.locator("#plugins iframe").count()).toBe(0);
    await page.goBack();
    await page.locator("#audit").waitFor({ state: "visible" });
    expect(await currentArea()).toContain("Activity");
    await page.goForward();
    await page.locator("#plugins").waitFor({ state: "visible" });
    expect(await currentArea()).toContain("Library");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("#plugins").waitFor({ state: "visible", timeout: 10000 });
    expect(await currentArea()).toContain("Library");

    await page.setViewportSize({ width: 1440, height: 700 });
    await rail.getByRole("link", { name: "Settings" }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const group of ["Files", "Commands", "Web", "Automation", "Memory", "Integrations"]) {
      await page.getByRole("heading", { name: group, exact: true }).waitFor({
        state: "visible",
        timeout: 5000,
      });
    }

    await setPermission(page, "Write workspace files", "Ask me");

    // Policy never allows unattended pushes, so that choice is not offered.
    await setPermission(page, "Remote git push", "Ask me");
    const push = page.getByRole("radiogroup", { name: "Permission for Remote git push" });
    expect(await push.getByRole("radio").allInnerTexts()).toEqual(["Off", "Ask me"]);

    await gotoRoute(page, "chat");
    await page.getByPlaceholder("Give Vanta Prime a task…").fill("Write draft.txt");
    await page.getByRole("button", { name: "Send", exact: true }).click();

    const card = page.locator("[data-approval]");
    const banner = page.locator("#approval-banner");
    await card.waitFor({ state: "visible", timeout: 10000 });
    const cardText = await card.innerText();
    expect(cardText).toContain("fs_write");
    expect(cardText).toContain("filesystem.writeWorkspace");
    expect(cardText).toContain("draft.txt");
    expect(cardText).toContain("VANTA UI WRITE PREVIEW");
    // The conversation already shows the card, so nothing repeats it.
    expect(await banner.count()).toBe(0);

    // Other areas keep the request visible and link to it.
    await gotoRoute(page, "library/sources");
    await banner.waitFor({ state: "visible", timeout: 5000 });
    expect(await banner.innerText()).toContain("1 approval waiting");
    expect(await card.count()).toBe(0);
    await banner.getByRole("link", { name: "Review" }).click();
    await card.waitFor({ state: "visible", timeout: 5000 });
    expect(await banner.count()).toBe(0);

    await card.getByRole("button", { name: "Approve once", exact: true }).click();
    await expect.poll(() => card.getAttribute("data-approval-state")).toBe("closed");
    await gotoRoute(page, "chat");
    await page.getByText("UI WRITE OK", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(fs.readFileSync(path.join(workspace, "draft.txt"), "utf8")).toBe(writeBody);

    await gotoRoute(page, "activity/snapshots");
    const snapshots = page.locator("#snapshots");
    await snapshots.getByText("draft.txt", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    fs.writeFileSync(path.join(workspace, "draft.txt"), "mutated after write\n");
    await snapshots.getByRole("button", { name: "Restore" }).click();
    await confirmDialog(page, "Restore this snapshot?", "Cancel");
    expect(fs.readFileSync(path.join(workspace, "draft.txt"), "utf8")).toBe(
      "mutated after write\n"
    );
    await snapshots.getByRole("button", { name: "Restore" }).click();
    await confirmDialog(page, "Restore this snapshot?", "Restore");
    await page.getByText("Restored draft.txt", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(fs.readFileSync(path.join(workspace, "draft.txt"), "utf8")).toBe(originalDraft);

    await page.setViewportSize({ width: 390, height: 844 });
    const bottomBar = page.getByRole("navigation", { name: "Console areas" });
    expect(await bottomBar.getByRole("link").allInnerTexts()).toEqual([
      "Chat",
      "Activity",
      "Automate",
      "Library",
      "Settings",
    ]);
    const routes = [
      ...Object.entries({
        activity: ["approvals", "audit", "improve", "observability", "snapshots"],
        automate: ["schedules", "workflows", "persistent", "subagents"],
        library: ["sources", "skills", "indexes", "plugins"],
        settings: ["capabilities", "providers", "agents", "channels", "connection"],
      }).flatMap(([area, views]) => views.map((view) => `${area}/${view}`)),
      "chat",
    ];
    for (const route of routes) {
      await gotoRoute(page, route);
      const overflow = await page.evaluate(() => {
        const limit = document.documentElement.clientWidth + 1;
        const bar = document.querySelector("nav.fixed")!.getBoundingClientRect();
        return {
          page: document.documentElement.scrollWidth <= limit,
          main: document.querySelector("main")!.scrollWidth <= limit,
          header: document.querySelector("header")!.scrollWidth <= limit,
          bar: bar.right <= limit,
        };
      });
      expect({ route, ...overflow }).toEqual({
        route,
        page: true,
        main: true,
        header: true,
        bar: true,
      });
    }

    await page.getByRole("button", { name: "Sessions", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Sessions drawer" });
    await drawer.locator("#sessions").waitFor({ state: "visible", timeout: 5000 });
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden", timeout: 5000 });

    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  }, 90_000);

  it("browses layered skills, live-validates a draft, and saves a workspace skill", async () => {
    const workspace = smoke.workspace("skills");
    const home = path.join(workspace, "home");
    fs.mkdirSync(home, { recursive: true });
    const bundled = path.join(workspace, "bundled-skills");
    fs.mkdirSync(path.join(bundled, "shared-skill"), { recursive: true });
    fs.writeFileSync(
      path.join(bundled, "shared-skill", "SKILL.md"),
      "---\nname: shared-skill\ndescription: Bundled copy.\n---\n\nBundled body.\n"
    );
    fs.mkdirSync(path.join(workspace, "skills", "shared-skill"), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, "skills", "shared-skill", "SKILL.md"),
      "---\nname: shared-skill\ndescription: Workspace copy.\nallowed-tools: fs_read\n---\n\nWorkspace body.\n"
    );
    fs.mkdirSync(path.join(workspace, "skills", "broken"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "skills", "broken", "SKILL.md"), "not a skill\n");

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      bundledSkillsDir: bundled,
      homeDir: home,
      approvalTimeoutMs: 8000,
    });

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);

    await signIn(page);

    await gotoRoute(page, "settings/capabilities");
    await setPermission(page, "Skill self-modification", "Allow");

    await gotoRoute(page, "library/skills");
    const panel = page.locator("#skills");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await panel.getByText("shared-skill", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await panel.getByText("workspace", { exact: false }).first().waitFor({
      state: "visible",
    });
    await panel.getByText("Shadows bundled", { exact: false }).waitFor({
      state: "visible",
    });
    await panel.locator("[data-invalid-skill='broken']").waitFor({
      state: "visible",
    });
    await panel.getByText("frontmatter", { exact: false }).first().waitFor({
      state: "visible",
    });

    await panel.locator("[data-skill-name='shared-skill']").click();
    await panel.getByText("Workspace body.", { exact: false }).waitFor({
      state: "visible",
      timeout: 5000,
    });

    await panel.getByRole("button", { name: "New Skill" }).click();
    await page.locator("#skill-editor-content").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#skill-editor-name").fill("release-notes");
    await page.locator("#skill-editor-content").fill("not a skill");
    await panel.locator("[data-skill-validation='Invalid']").waitFor({
      state: "visible",
      timeout: 5000,
    });

    const draft = `---
name: release-notes
description: Draft release notes from merged changes.
allowed-tools: fs_read
---

Collect merged changes and summarize them.
`;
    await page.locator("#skill-editor-content").fill(draft);
    await panel.locator("[data-skill-validation='Valid']").waitFor({
      state: "visible",
      timeout: 5000,
    });
    await panel.getByRole("button", { name: "Save" }).click();
    await panel.locator("[data-skill-save-status='saved']").waitFor({
      state: "visible",
      timeout: 10000,
    });
    await panel.getByRole("button", { name: "Open Snapshots" }).waitFor({
      state: "visible",
    });
    expect(
      fs.readFileSync(path.join(workspace, "skills", "release-notes", "SKILL.md"), "utf8")
    ).toContain("Collect merged changes");

    expect(errors.page).toEqual([]);
  }, 90_000);

  it("renders the Persistent Run card and wires Start, Pause, and Stop", async () => {
    const workspace = smoke.workspace("persistent");
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider: LlmProvider = {
      id: "ui-persistent-provider",
      async complete() {
        await held;
        return { content: "working", toolCalls: [] };
      },
    };
    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider,
      model: "ui-persistent-model",
    });

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);
    await signIn(page);

    await gotoRoute(page, "automate/persistent");
    const card = page.locator("#persistent");
    await card.getByText("Persistent run", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await card.getByLabel("Outcome").fill("Write a status note");
    await card.getByLabel("Verification").fill("note exists");
    await card.getByLabel("Constraints").fill("workspace only");
    await card.getByLabel("Boundaries").fill("no network");
    await card.getByLabel("Stop when").fill("note written");
    await card.getByRole("button", { name: "Start persistent run" }).click();
    await card.getByText("active", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await card.getByRole("button", { name: "Pause persistent run" }).click();
    await card.getByText("paused", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await card.getByRole("button", { name: "Stop persistent run" }).click();
    await confirmDialog(page, "Stop this persistent run?", "Stop run");
    await card.getByText("stopped", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    release?.();
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("opens the Improve panel, inspects untrusted evidence, and approves then rolls back a candidate", async () => {
    const workspace = smoke.workspace("improve");
    const baseline = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary.
`;
    const candidateSkill = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary with dated headings.
`;
    fs.mkdirSync(path.join(workspace, "skills", "foo"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), baseline);

    const provider: LlmProvider = {
      id: "ui-improve-provider",
      async complete(req) {
        const last = req.messages[req.messages.length - 1];
        if (last?.role === "tool") {
          return { content: "wrote invalid json", toolCalls: [] };
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "bad-json",
              name: "fs_write",
              arguments: { path: "broken.json", content: "{not json" },
            },
          ],
        };
      },
    };

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider,
      model: "ui-improve-model",
    });

    const rpc = await connectSmokeRpc(gatewayHandle.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "allow",
    });
    await rpc("agent.prompt", { sessionId: "ui-improve", prompt: "write invalid json" });
    const listed = (await rpc("evidence.list", {
      sessionId: "ui-improve",
      source: "post_check_fail",
    })) as { evidence: Array<{ record: { evidenceId: string; evidenceSha256: string } }> };
    const evidence = listed.evidence[0];
    expect(evidence).toBeTruthy();
    await rpc("improve.lessons.record", {
      scope: "skill",
      failureClass: "bad_input",
      title: "Validate JSON artifacts after write",
      pattern: "POST_CHECK_FAIL malformed json",
      guidance: "Re-read the artifact and confirm it parses as JSON before continuing.",
      evidenceRefs: [
        {
          evidenceId: evidence!.record.evidenceId,
          evidenceSha256: evidence!.record.evidenceSha256,
        },
      ],
    });
    const proposed = (await rpc("improve.candidates.propose", {
      targetKind: "skill",
      targetPath: "skills/foo/SKILL.md",
      candidateContent: candidateSkill,
      evidenceRefs: [
        {
          evidenceId: evidence!.record.evidenceId,
          evidenceSha256: evidence!.record.evidenceSha256,
        },
      ],
    })) as { candidate: { candidateId: string } };
    await rpc("improve.candidates.probe", {
      candidateId: proposed.candidate.candidateId,
      isolation: "sandbox-copy",
      fixtures: [
        {
          id: "skill-present",
          description: "skill file remains present",
          command: "test -f skills/foo/SKILL.md",
        },
      ],
    });
    rpc.close();

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);
    await signIn(page);

    await gotoRoute(page, "activity/improve");
    const panel = page.locator("#improve");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await panel.getByRole("heading", { name: "Improvements" }).waitFor({ state: "visible" });
    await panel.locator(`[data-candidate-id="${proposed.candidate.candidateId}"]`).click();
    await panel.locator("[data-improve-diff='candidate']").waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(await panel.locator("[data-improve-diff='candidate']").innerText()).toContain(
      "dated headings"
    );
    await panel.getByRole("tab", { name: "Evidence" }).click();
    await panel.getByText("Untrusted data", { exact: false }).waitFor({ state: "visible" });
    await panel.locator(`[data-evidence-id="${evidence!.record.evidenceId}"]`).click();
    await panel.getByText(evidence!.record.evidenceSha256, { exact: false }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    await panel.getByRole("tab", { name: "Lessons" }).click();
    await panel.getByText("Suggest-only lessons", { exact: false }).waitFor({
      state: "visible",
    });
    await panel.getByText("Validate JSON artifacts after write").click();
    await panel.getByText(evidence!.record.evidenceSha256, { exact: false }).waitFor({
      state: "visible",
    });

    await panel.getByRole("tab", { name: "Proposals" }).click();
    await panel.locator(`[data-candidate-id="${proposed.candidate.candidateId}"]`).click();
    await panel.getByRole("button", { name: "Approve", exact: true }).click();
    await confirmDialog(page, "Approve this improvement?", "Approve");
    const rollback = panel.getByRole("button", { name: "Roll back", exact: true });
    await rollback.waitFor({ state: "visible", timeout: 10000 });
    expect(fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8")).toBe(
      candidateSkill
    );
    await rollback.click();
    await confirmDialog(page, "Roll back this improvement?", "Roll back");
    await expect
      .poll(() => fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8"))
      .toBe(baseline);
    expect(errors.page).toEqual([]);
  }, 90_000);

  it("opens the Workflows & VCS panel, runs a workflow, and inspects a worktree diff", async () => {
    const workspace = smoke.workspace("workflows");
    const git = (args: string[]) =>
      execFileSync("git", ["-C", workspace, ...args], {
        encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      }).trim();
    git(["init", "-b", "main"]);
    git(["config", "user.email", "vcs@example.test"]);
    git(["config", "user.name", "Vanta Test"]);
    fs.writeFileSync(path.join(workspace, "README.md"), "primary\n");
    fs.writeFileSync(
      path.join(workspace, "echo.vanta.yaml"),
      `apiVersion: vanta.workflows/v1
name: echo-pipeline
version: "1.0.0"
description: Deterministic echo workflow
inputs:
  message:
    type: string
    required: true
capabilities: []
budget:
  profile: local
steps:
  - id: echo
    name: Echo message
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
    outputSchema:
      type: object
      required: [text]
      properties:
        text:
          type: string
    gate:
      checks:
        - property: output.text
          equals: "{{ inputs.message }}"
outputs:
  schema:
    type: object
    required: [text]
    properties:
      text:
        type: string
  values:
    text: "{{ steps.echo.outputs.text }}"
`
    );
    git(["add", "README.md", "echo.vanta.yaml"]);
    git(["commit", "-m", "init"]);

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
    });

    const rpc = await connectSmokeRpc(gatewayHandle.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "vcs.local",
      enabled: true,
      approval: "allow",
    });
    const created = (await rpc("vcs.worktree.create", { runId: "run_ui" })) as {
      path: string;
      branch: string;
    };
    fs.writeFileSync(path.join(created.path, "notes.txt"), "isolated change\n");
    rpc.close();

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);
    await signIn(page);

    await gotoRoute(page, "automate/workflows");
    const panel = page.locator("#workflows");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await panel.getByRole("heading", { name: "Workflows & VCS" }).waitFor({ state: "visible" });
    await panel.locator("[data-workflow-path='echo.vanta.yaml']").click();
    await expect
      .poll(async () => panel.locator("[data-workflow-budget='profile']").innerText())
      .toContain("local");
    expect(await panel.locator("[data-workflow-capabilities='declared']").innerText()).toContain(
      "(none)"
    );
    // The declared input has its own field, and the JSON view shows the same value.
    const run = panel.getByRole("button", { name: "Run", exact: true });
    expect(await run.isDisabled()).toBe(true);
    await panel.locator("[data-workflow-field='message'] input").fill("hello");
    await panel.getByRole("button", { name: "Edit as JSON" }).click();
    expect(
      JSON.parse(await panel.locator("[data-workflow-inputs='json']").inputValue())
    ).toEqual({ message: "hello" });
    await panel.getByRole("button", { name: "Validate" }).click();
    await run.click();
    await panel.locator("[data-workflow-run]").first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    const runRow = panel.locator("[data-workflow-run]").first();
    const runId = await runRow.getAttribute("data-workflow-run");
    expect(runId).toBeTruthy();
    await runRow.getByRole("button", { name: runId! }).click();
    await panel.locator(`[data-workflow-run-detail="${runId}"]`).waitFor({
      state: "visible",
      timeout: 5000,
    });
    expect(await panel.locator(`[data-workflow-run-detail="${runId}"]`).innerText()).toContain(
      "inputSha256:"
    );
    expect(await panel.locator(`[data-workflow-run-detail="${runId}"]`).innerText()).toContain(
      "VERIFY_PASS"
    );

    await panel.getByRole("tab", { name: "Worktrees & Diff-First VCS" }).click();
    await panel.locator("[data-vcs-push-policy='notice']").waitFor({ state: "visible" });
    expect(await panel.locator("[data-vcs-push-policy='notice']").innerText()).toMatch(
      /permission and your explicit human approval/i
    );
    await panel.locator("[data-worktree-run='run_ui']").click();
    await panel.getByRole("button", { name: "Inspect diff" }).click();
    await panel.locator("[data-worktree-diff='unified']").waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(await panel.locator("[data-worktree-diff='unified']").innerText()).toContain(
      "notes.txt"
    );
    await panel.getByRole("button", { name: "Remove worktree" }).click();
    await confirmDialog(page, "Remove this worktree?", "Remove worktree");
    await expect
      .poll(async () => panel.locator("[data-worktree-run='run_ui']").count())
      .toBe(0);
    expect(errors.page).toEqual([]);
  }, 90_000);

  it("renders Phase 6 panels from gateway data and switches their tabs", async () => {
    const bodies: string[] = [];
    const hook = http.createServer((req, res) => {
      if (req.method === "GET" && (req.url ?? "").includes("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "image-model" }] }));
        return;
      }
      if (req.method === "POST" && (req.url ?? "").includes("/images/generations")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                b64_json:
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
              },
            ],
          })
        );
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        bodies.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve, reject) => {
      hook.once("error", reject);
      hook.listen(0, "127.0.0.1", () => resolve());
    });
    const hookAddress = hook.address();
    if (!hookAddress || typeof hookAddress === "string") {
      throw new Error("Phase 6 smoke server did not bind.");
    }
    const hookUrl = `http://127.0.0.1:${hookAddress.port}`;

    const workspace = smoke.workspace("phase6");
    fs.writeFileSync(
      path.join(workspace, "settings.json"),
      JSON.stringify({
        workspaceRoot: workspace,
        providers: {
          activeId: "smoke-chat",
          entries: [
            {
              id: "smoke-chat",
              label: "Smoke chat",
              kind: "mock",
              baseUrl: "",
              model: "smoke-model",
              roles: ["chat"],
              secretRef: "none",
            },
            {
              id: "smoke-media",
              label: "Smoke media",
              kind: "local-http",
              baseUrl: `${hookUrl}/v1`,
              model: "image-model",
              roles: ["media"],
              declaredHosts: ["127.0.0.1"],
              secretRef: "none",
            },
          ],
          fallbackChains: {
            chat: ["smoke-chat"],
            media: ["smoke-media"],
          },
        },
      })
    );
    fs.writeFileSync(
      path.join(workspace, "channels.json"),
      JSON.stringify({
        channels: [
          {
            id: "ops-hook",
            adapter: "webhook",
            recipientAllowlist: ["ops-room"],
            allowedCapabilities: ["filesystem.readWorkspace"],
            outboundUrl: `${hookUrl}/hooks/report`,
            declaredHosts: ["127.0.0.1"],
            secretRef: "none",
          },
        ],
      })
    );

    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider: {
        id: "ui-phase6-provider",
        complete: async () => ({ content: "scheduled digest ready", toolCalls: [] }),
      },
      model: "ui-phase6-model",
      approvalTimeoutMs: 30000,
    });

    const rpc = await connectSmokeRpc(gatewayHandle.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "media.generate",
      enabled: true,
      approval: "allow",
    });
    await rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    await rpc("settings.setCapability", {
      key: "channels.externalSend",
      enabled: true,
      approval: "allow",
    });
    const generated = (await rpc("media.generate", {
      prompt: "smoke pixel",
      kind: "image",
    })) as { artifactId: string; artifactSha256: string };
    expect(generated.artifactId).toMatch(/^art_/);
    const created = (await rpc("cron.create", {
      name: "nightly-digest",
      cronExpr: "0 2 * * *",
      prompt: "Write the nightly digest",
      regulatoryMode: false,
      missedRunPolicy: "catch_up",
      deliverTo: { channelId: "ops-hook", recipient: "ops-room" },
    })) as { job: { id: string } };
    const triggered = (await rpc("cron.trigger", { id: created.job.id })) as {
      delivered: boolean;
      receiptId?: string;
    };
    expect(triggered.delivered).toBe(true);
    expect(triggered.receiptId).toBeTruthy();
    await rpc("settings.setCapability", {
      key: "channels.externalSend",
      enabled: true,
      approval: "ask",
    });
    const pendingSend = rpc("channels.send", {
      channelId: "ops-hook",
      recipient: "ops-room",
      text: "awaiting operator approval",
    });
    await expect
      .poll(async () => {
        const listed = (await rpc("approval.list")) as { approvals: unknown[] };
        return listed.approvals.length;
      })
      .toBeGreaterThan(0);

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);
    await signIn(page);

    await gotoRoute(page, "settings/providers");
    const providers = page.locator("#providers");
    await providers.getByRole("heading", { name: "Providers & media" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    await providers.locator("[data-provider-role='chat']").waitFor({ state: "visible" });
    expect(await providers.locator("[data-provider-chain='chat']").innerText()).toContain(
      "smoke-chat"
    );
    expect(await providers.locator("[data-provider-chain='media']").innerText()).toContain(
      "smoke-media"
    );
    expect(await providers.locator("[data-provider-host='smoke-media']").innerText()).toContain(
      "127.0.0.1"
    );
    await providers.getByRole("button", { name: "Check health" }).click();
    await expect
      .poll(async () => providers.locator("[data-provider-id='smoke-chat']").innerText())
      .toMatch(/available/i);
    await expect
      .poll(async () => providers.locator("[data-provider-id='smoke-media']").innerText())
      .toMatch(/available/i);

    await providers.getByRole("tab", { name: "Media artifacts" }).click();
    await providers.locator(`[data-artifact-id="${generated.artifactId}"]`).click();
    await providers.locator(`[data-artifact-detail="${generated.artifactId}"]`).waitFor({
      state: "visible",
      timeout: 5000,
    });
    expect(
      await providers.locator(`[data-artifact-sha="${generated.artifactId}"]`).innerText()
    ).toContain(generated.artifactSha256.slice(0, 12));
    expect(
      await providers.locator(`[data-artifact-audit="${generated.artifactId}"]`).innerText()
    ).toContain("audit");
    await providers.getByRole("tab", { name: "Providers" }).click();
    await providers.locator("[data-provider-role='vision']").waitFor({ state: "visible" });

    await gotoRoute(page, "settings/channels");
    const channels = page.locator("#channels");
    await channels.getByRole("heading", { name: "Channels" }).waitFor({
      state: "visible",
    });
    expect(await channels.locator("[data-channel-isolation='notice']").innerText()).toMatch(
      /intersection of global policy/i
    );
    expect(await channels.locator("[data-channel-origin='ops-hook']").innerText()).toContain(
      "channel:ops-hook"
    );
    expect(await channels.locator("[data-channel-allowlist='ops-hook']").innerText()).toContain(
      "ops-room"
    );
    expect(await channels.locator("[data-channel-host='ops-hook']").innerText()).toContain(
      "127.0.0.1"
    );
    expect(await channels.locator("[data-channel-grant='ops-hook']").innerText()).toContain(
      "filesystem.readWorkspace"
    );
    const approval = channels.locator("[data-channel-approval]").first();
    await approval.waitFor({ state: "visible", timeout: 5000 });
    await approval.getByRole("button", { name: "Approve once" }).click();
    await pendingSend;
    await channels.getByRole("button", { name: "Refresh" }).click();
    await channels.getByRole("tab", { name: "Delivery receipts" }).click();
    await expect
      .poll(async () => channels.locator("[data-channel-receipt]").count())
      .toBeGreaterThan(0);
    await channels.getByRole("tab", { name: "Channels" }).click();
    await channels.locator("[data-channel-id='ops-hook']").waitFor({ state: "visible" });

    await gotoRoute(page, "automate/schedules");
    const history = page.locator("#history");
    await history.getByRole("heading", { name: "Schedule history" }).waitFor({
      state: "visible",
    });
    await history.locator(`[data-scheduler-job="${created.job.id}"]`).waitFor({
      state: "visible",
    });
    expect(await history.locator(`[data-missed-policy="${created.job.id}"]`).innerText()).toBe(
      "catch_up"
    );
    await history.getByRole("tab", { name: "Run history" }).click();
    const run = history.locator("[data-scheduler-run]").first();
    await run.waitFor({ state: "visible", timeout: 5000 });
    expect(await run.locator("[data-citation-status]").innerText()).toMatch(/not required/i);
    await history.getByRole("tab", { name: "Delivery receipts" }).click();
    const receipt = history.locator(`[data-scheduler-receipt="${triggered.receiptId}"]`);
    await receipt.waitFor({ state: "visible", timeout: 5000 });
    expect(await receipt.innerText()).toContain("127.0.0.1");
    expect(await receipt.locator("[data-scheduler-audit]").innerText()).toContain("audit");
    await history.getByRole("tab", { name: "Jobs" }).click();
    await history.getByText("nightly-digest").waitFor({ state: "visible" });

    expect(bodies.some((body) => body.includes("scheduled digest ready"))).toBe(true);
    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
    await new Promise<void>((resolve) => hook.close(() => resolve()));
  }, 90_000);

  it("renders Phase 7 agent, signed-index, and observability panels from gateway data", async () => {
    const workspace = smoke.workspace("phase7");
    const gatewayHandle = await smoke.gateway({
      workspaceRoot: workspace,
      provider: {
        id: "ui-phase7-provider",
        complete: async () => ({
          content: "phase 7 smoke",
          toolCalls: [],
          usage: { promptTokens: 16, completionTokens: 4, totalTokens: 20 },
        }),
      },
      model: "ui-phase7-model",
    });

    const rpc = await connectSmokeRpc(gatewayHandle.port, TOKEN);
    await rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Routes operator traffic.",
      systemPrompt: "Handle operator work.",
      skills: ["release-notes"],
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
      messaging: { allowSendTo: ["beta"], allowReceiveFrom: ["beta"] },
    });
    await rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Receives stamped messages.",
      systemPrompt: "Receive work.",
      messaging: { allowSendTo: ["alpha"], allowReceiveFrom: ["alpha"] },
    });
    await rpc("agents.routes.set", {
      rules: [
        {
          id: "alpha-default",
          priority: 10,
          match: { default: true },
          targetAgentId: "alpha",
          enabled: true,
        },
      ],
    });
    const sent = (await rpc("agents.send", {
      agentId: "alpha",
      toAgentId: "beta",
      payload: { text: "handoff" },
    })) as { id: string; origin: string; hopDepth: number };
    expect(sent.origin).toBe("agent:alpha");

    const pair = generateIndexKeyPair("ops-1");
    await rpc("index.keys.add", {
      keyId: pair.keyId,
      publicKeyPem: pair.publicKeyPem,
    });
    const payload: SignedIndexPayload = {
      version: 1,
      indexId: "ui-phase7-index",
      publishedAt: "2026-12-22T00:00:00.000Z",
      entries: [
        {
          id: "release-notes",
          kind: "skill",
          version: "1.0.0",
          sha256: "a".repeat(64),
          declaredCapabilities: [],
          relativePath: "release-notes/SKILL.md",
          metadata: {},
        },
      ],
    };
    const envelope = signIndex(payload, pair.keyId, pair.privateKeyPem);
    const verified = (await rpc("index.verify", {
      envelope,
      requireSigned: true,
    })) as { ok: boolean };
    expect(verified.ok).toBe(true);

    const library = path.join(workspace, "library");
    const skillDir = path.join(library, "release-notes");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---
name: release-notes
description: Imported release notes skill.
version: 1.0.0
---

Summarize the release notes.
`
    );
    const importEnvelope = signIndex(
      {
        version: 1,
        indexId: "ui-phase7-import",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "release-notes",
            kind: "skill",
            version: "1.0.0",
            sha256: digestSkillDirectory(skillDir),
            declaredCapabilities: [],
            relativePath: "release-notes",
            metadata: {},
          },
        ],
      },
      pair.keyId,
      pair.privateKeyPem
    );
    const imported = (await rpc("skills.import", {
      sourceDir: library,
      targetDir: path.join(workspace, "skills"),
      envelope: importEnvelope,
    })) as { ok: boolean };
    expect(imported.ok).toBe(true);

    await rpc("observability.usage.record", {
      runId: "ui-phase7-run",
      agentId: "alpha",
      provider: "ui-phase7-provider",
      model: "ui-phase7-model",
      inputTokens: 40,
      outputTokens: 10,
      cachedTokens: 2,
    });
    await rpc("agent.prompt", {
      prompt: "phase 7 smoke turn",
      sessionId: "ui-phase7-session",
    });
    rpc.close();

    const page = await smoke.page(gatewayHandle.port);
    const errors = collectErrors(page);
    await signIn(page);

    await gotoRoute(page, "settings/agents");
    const agents = page.locator("#agents");
    await agents
      .getByRole("heading", { name: "Agents" })
      .waitFor({ state: "visible", timeout: 5000 });
    await agents.locator("[data-agent-id='alpha']").waitFor({ state: "visible" });
    expect(await agents.locator("[data-agent-skills='alpha']").innerText()).toContain(
      "release-notes"
    );
    expect(await agents.locator("[data-agent-grants='alpha']").innerText()).toContain(
      "Read workspace files (allow)"
    );
    await agents.getByRole("tab", { name: "Routing rules" }).click();
    await agents.locator("[data-route-id='alpha-default']").waitFor({ state: "visible" });
    await agents.getByRole("tab", { name: "Messages" }).click();
    const message = agents.locator(`[data-agent-message="${sent.id}"]`);
    await message.waitFor({ state: "visible" });
    expect(await message.locator(`[data-message-origin="${sent.id}"]`).innerText()).toBe(
      "agent:alpha"
    );
    expect(await message.locator(`[data-message-hops="${sent.id}"]`).innerText()).toContain(
      "hop 1"
    );
    await agents.getByRole("tab", { name: "Profiles" }).click();
    await agents.locator("[data-agent-id='beta']").waitFor({ state: "visible" });

    await gotoRoute(page, "library/indexes");
    const indexes = page.locator("#indexes");
    await indexes
      .getByRole("heading", { name: "Signed index" })
      .waitFor({ state: "visible" });
    await indexes.locator("[data-index-key='ops-1']").waitFor({ state: "visible" });
    expect(await indexes.locator("[data-index-verification='status']").innerText()).toMatch(
      /verified/i
    );
    await indexes.getByRole("tab", { name: "Imported skills" }).click();
    await indexes.locator("[data-imported-skill='release-notes']").waitFor({
      state: "visible",
    });
    expect(
      (await indexes.locator("[data-skill-digest='release-notes']").innerText()).length
    ).toBeGreaterThan(8);
    await indexes.getByRole("tab", { name: "Trusted keys" }).click();
    await indexes.locator("[data-index-key='ops-1']").waitFor({ state: "visible" });

    await gotoRoute(page, "activity/observability");
    const observe = page.locator("#observe");
    await observe.getByRole("heading", { name: "Traces" }).waitFor({
      state: "visible",
    });
    await expect
      .poll(async () => observe.locator("[data-observe-span]").count())
      .toBeGreaterThan(0);
    expect(await observe.locator("[data-observe-stat='input']").innerText()).toMatch(/\d+/);
    await observe.getByRole("tab", { name: "Token & cost" }).click();
    await observe.locator("[data-observe-costs='table']").waitFor({ state: "visible" });
    await observe.locator("[data-cost-agent='alpha']").waitFor({ state: "visible" });
    await observe.locator("[data-cost-model='ui-phase7-model']").waitFor({
      state: "visible",
    });
    await observe.getByRole("tab", { name: "Run timeline" }).click();
    await observe.getByText("agents.send").first().waitFor({ state: "visible" });

    await gotoRoute(page, "settings/agents");
    await agents.getByRole("heading", { name: "Agents" }).waitFor({
      state: "visible",
    });

    expect(errors.page).toEqual([]);
    expect(errors.console).toEqual([]);
  }, 90_000);
});
