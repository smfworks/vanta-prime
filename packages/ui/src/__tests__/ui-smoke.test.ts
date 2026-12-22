import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "@vanta-prime/gateway";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  digestSkillDirectory,
  generateIndexKeyPair,
  signIndex,
  type SignedIndexPayload,
} from "@vanta-prime/skills";

const TOKEN = "ui-smoke-gateway-token-0123456789";
const SAMPLE = "VANTA UI SMOKE: alpha-4471";
const FINAL_OUTPUT = "UI SMOKE READ OK";

function findChromium(): string | null {
  const candidates = [
    process.env.VANTA_CHROMIUM,
    "/usr/sbin/chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

const CHROMIUM = findChromium();
const ENABLED = process.env.VANTA_UI_SMOKE === "1";
const uiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const distDir = path.join(uiDir, "dist");

const MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function startStaticServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(
      new URL(req.url ?? "/", "http://127.0.0.1").pathname
    );
    const requested =
      pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const candidate = path.resolve(distDir, requested);
    const inDist = candidate === distDir || candidate.startsWith(`${distDir}${path.sep}`);
    const filePath =
      !inDist
        ? path.join(distDir, "index.html")
        : fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : path.join(distDir, "index.html");
    const entry = path.extname(filePath);
    res.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": MIME[entry] ?? "application/octet-stream",
    });
    res.end(fs.readFileSync(filePath));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Static server did not return a TCP port."));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}/`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

let workspace: string | null = null;
let gateway: GatewayHandle | null = null;
let staticServer: { url: string; close: () => Promise<void> } | null = null;
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

afterEach(async () => {
  await browser?.close();
  browser = null;
  await gateway?.close();
  gateway = null;
  await staticServer?.close();
  staticServer = null;
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = null;
  }
});

async function dismissWizardIfOpen(
  page: Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>>
): Promise<void> {
  const wizard = page.getByRole("dialog", { name: "Setup Wizard" });
  await expect
    .poll(async () => {
      const wizardVisible = await wizard.isVisible().catch(() => false);
      const setupVisible = await page
        .getByRole("button", { name: "Setup Wizard" })
        .isVisible()
        .catch(() => false);
      return wizardVisible || setupVisible;
    })
    .toBe(true);
  if (await wizard.isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "Dismiss setup wizard" }).click();
    await wizard.waitFor({ state: "hidden", timeout: 10000 });
  }
}

describe.skipIf(!ENABLED)("Operator Console smoke", () => {
  it("gates fs_read with an approval card, verifies the audit chain, and signs out cleanly", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-smoke-"));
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider,
      model: "ui-smoke-model",
      approvalTimeoutMs: 5000,
    });
    gateway = gatewayHandle;

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });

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

    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
    expect(await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))).toBe(TOKEN);
    expect(await page.evaluate(() => window.localStorage.getItem("vp_gateway_token"))).toBeNull();
    await dismissWizardIfOpen(page);

    await page.getByRole("switch", { name: "Enable Read workspace files" }).click();
    await page.getByRole("switch", { name: "Disable Read workspace files" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    await page.getByText("SETTINGS_CHANGED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByLabel("approvalaskallow").selectOption("ask");
    await expect.poll(() => page.getByLabel("approvalaskallow").inputValue()).toBe("ask");
    await expect
      .poll(() => page.getByText("SETTINGS_CHANGED", { exact: false }).count())
      .toBeGreaterThanOrEqual(2);

    await page.getByPlaceholder("Give Vanta Prime a task…").fill("Read notes.txt");
    await page.getByRole("button", { name: /Execute/i }).click();

    const pending = page.locator("#approval-banner");
    await pending.waitFor({ state: "visible", timeout: 10000 });
    const pendingText = await pending.innerText();
    expect(pendingText).toContain("Pending approvals");
    expect(pendingText).toContain("fs_read");
    expect(pendingText).toContain("notes.txt");
    expect(pendingText).toContain("filesystem.readWorkspace");
    expect(pendingText.toLowerCase()).toContain("medium risk");
    expect(await page.getByText(FINAL_OUTPUT, { exact: false }).count()).toBe(0);
    expect(await page.getByText("APPROVAL_GRANTED", { exact: false }).count()).toBe(0);

    await page.getByRole("button", { name: /Approve/i }).click();
    await pending.waitFor({ state: "detached", timeout: 10000 });
    await page.getByText(FINAL_OUTPUT, { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByText("APPROVAL_GRANTED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByText("APPROVAL_REQUIRED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(toolOutput).toContain(SAMPLE);

    await page.getByRole("button", { name: /Verify chain/i }).click();
    const chain = page.getByText(/Audit chain OK/i);
    await chain.waitFor({ state: "visible", timeout: 10000 });
    expect(await chain.innerText()).toMatch(/^AUDIT CHAIN OK — 8 EVENTS VERIFIED\.$/i);
    await page.getByText("PASS", { exact: true }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    await page.getByRole("button", { name: "Sign out" }).click();
    await page.locator("#gateway-token").waitFor({ state: "visible", timeout: 10000 });
    expect(await page.locator("#gateway-token").inputValue()).toBe("");
    expect(await page.evaluate(() => window.sessionStorage.getItem("vp_gateway_token"))).toBeNull();
    expect(await page.evaluate(() => window.localStorage.getItem("vp_gateway_token"))).toBeNull();
    await page.getByText("Connect to gateway", { exact: true }).waitFor({ state: "visible" });
    await expect.poll(() => page.getByRole("button", { name: "Sign out" }).count()).toBe(0);
    expect(pageErrors).toEqual([]);
  }, 60_000);

  it("walks the onboarding wizard through provider setup, posture, and source skip", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-wizard-"));
    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      approvalTimeoutMs: 5000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });

    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });

    const wizard = page.getByRole("dialog", { name: "Setup Wizard" });
    await wizard.waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#wizard-provider-kind").selectOption("mock");
    await page.locator("#wizard-provider-id").fill("wizard-mock");
    await page.locator("#wizard-provider-label").fill("Wizard mock");
    await page.locator("#wizard-provider-model").fill("wizard-mock-model");
    await page.locator("#wizard-provider-api-key-ref").fill("none");
    await page.getByRole("button", { name: "Test connection" }).click();
    await page.getByText(/PASS ·/).waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Save and continue" }).click();

    const observer = page.getByRole("button", { name: /Observer/ });
    await observer.click();
    await observer.getByText("filesystem.readWorkspace: ON (ask)").waitFor({
      state: "visible",
      timeout: 5000,
    });
    await page.getByRole("button", { name: "Apply and continue" }).click();

    await page.getByRole("button", { name: "Skip for now" }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Skip for now" }).click();
    await wizard.waitFor({ state: "hidden", timeout: 10000 });

    await page.getByRole("switch", { name: "Disable Read workspace files" }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await expect.poll(() => page.getByLabel("approvalaskallow").inputValue()).toBe("ask");
    await page.getByText("SETTINGS_CHANGED", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(await page.getByText("1/17", { exact: false }).count()).toBeGreaterThan(0);

    await page.getByRole("button", { name: "Setup Wizard" }).click();
    await wizard.waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Dismiss setup wizard" }).click();
    await wizard.waitFor({ state: "hidden", timeout: 10000 });
    await page.getByPlaceholder("Give Vanta Prime a task…").waitFor({
      state: "visible",
      timeout: 5000,
    });
    expect(pageErrors).toEqual([]);
  }, 60_000);

  it("creates and switches sessions, reloads transcripts, searches, and renders streaming tokens", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-sessions-"));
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider,
      model: "ui-session-model",
      approvalTimeoutMs: 5000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });

    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    await page.getByRole("button", { name: "New Session" }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.getByPlaceholder("Give Vanta Prime a task…").fill("alpha session unique-aaa");
    await page.getByRole("button", { name: /Execute/i }).click();
    await page.getByText("echo:alpha session unique-aaa", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    const firstSessionId = await page.evaluate(() =>
      window.localStorage.getItem("vp_active_session")
    );
    expect(firstSessionId).toBeTruthy();

    await page.getByRole("button", { name: "New Session" }).click();
    await page.getByPlaceholder("Give Vanta Prime a task…").fill("beta session unique-bbb");
    await page.getByRole("button", { name: /Execute/i }).click();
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
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);
    await page.locator("#stream").getByText("echo:beta session unique-bbb", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    await page.getByPlaceholder("Give Vanta Prime a task…").fill("STREAMTEST please");
    await page.getByRole("button", { name: /Execute/i }).click();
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
    await page.getByRole("button", { name: /Execute/i }).click();
    await page.getByText("HANGING", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    await page.locator("#stream").getByRole("button", { name: /Stop/i }).click();
    await page.getByText("Turn cancelled.", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    expect(pageErrors).toEqual([]);
  }, 90_000);

  it("renders labelled navigation, grouped capabilities, a pinned write preview, and a narrow layout", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-polish-"));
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider,
      model: "ui-polish-model",
      approvalTimeoutMs: 15000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });

    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    const rail = page.getByRole("navigation", { name: "Console sections" });
    await rail.waitFor({ state: "visible", timeout: 10000 });
    for (const label of [
      "Operator Stream",
      "Sessions",
      "Capabilities",
      "Sources",
      "Skills",
      "Plugins",
      "Snapshots",
      "Schedules",
      "Improve",
      "Workflows & VCS",
      "Providers & Media",
      "External Channels",
      "Scheduler History",
      "Multi-Agent Routing & Messaging",
      "Signed Index & Skill Importers",
      "Observability",
      "Audit",
    ]) {
      await rail.getByRole("link", { name: label }).waitFor({ state: "visible" });
    }

    await rail.getByRole("link", { name: "Plugins" }).click();
    await page.locator("#plugins").waitFor({ state: "visible", timeout: 5000 });
    expect(await page.locator("#plugins iframe").count()).toBe(0);

    await rail.getByRole("link", { name: "Audit" }).click();
    await page.locator("#audit").waitFor({ state: "visible", timeout: 5000 });
    await expect
      .poll(async () =>
        page.locator("#audit").evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return rect.top < window.innerHeight && rect.bottom > 0;
        })
      )
      .toBe(true);

    await rail.getByRole("link", { name: "Capabilities" }).click();
    await page.getByRole("heading", { name: "Workspace & Files" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    await page.getByRole("heading", { name: "Execution & Backends" }).waitFor({
      state: "visible",
    });
    await page.getByRole("heading", { name: "Network & Research" }).waitFor({
      state: "visible",
    });
    await page.getByRole("heading", { name: "Autonomy & Self-Modification" }).waitFor({
      state: "visible",
    });
    await page.getByRole("heading", { name: "Channels & Schedules" }).waitFor({
      state: "visible",
    });

    await page.getByRole("switch", { name: "Enable Write workspace files" }).click();
    await page.getByRole("switch", { name: "Disable Write workspace files" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    const writeCard = page.locator("[data-capability-group='workspace']");
    await writeCard.locator("select").selectOption("ask");

    await page.getByPlaceholder("Give Vanta Prime a task…").fill("Write draft.txt");
    await page.getByRole("button", { name: /Execute/i }).click();

    const banner = page.locator("#approval-banner");
    await banner.waitFor({ state: "visible", timeout: 10000 });
    const bannerText = await banner.innerText();
    expect(bannerText).toContain("fs_write");
    expect(bannerText).toContain("filesystem.writeWorkspace");
    expect(bannerText).toContain("draft.txt");
    expect(bannerText).toContain("VANTA UI WRITE PREVIEW");
    expect(
      await banner.evaluate((node) => getComputedStyle(node.parentElement!).position)
    ).toBe("sticky");

    await page.locator("#audit").scrollIntoViewIfNeeded();
    await expect.poll(async () => banner.isVisible()).toBe(true);

    await banner.getByRole("button", { name: /Approve/i }).click();
    await banner.waitFor({ state: "detached", timeout: 10000 });
    await page.getByText("UI WRITE OK", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(fs.readFileSync(path.join(workspace, "draft.txt"), "utf8")).toBe(writeBody);

    const snapshots = page.locator("#snapshots");
    await snapshots.getByText("draft.txt", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    fs.writeFileSync(path.join(workspace, "draft.txt"), "mutated after write\n");
    await snapshots.getByRole("button", { name: "Restore" }).click();
    await page.getByText("Restored draft.txt", { exact: false }).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    expect(fs.readFileSync(path.join(workspace, "draft.txt"), "utf8")).toBe(originalDraft);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open navigation" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      return {
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
      };
    });
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);

    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Console navigation" });
    await drawer.waitFor({ state: "visible", timeout: 5000 });
    await drawer.getByRole("link", { name: "Sessions" }).click();
    await drawer.waitFor({ state: "hidden", timeout: 5000 });
    await page.locator("#sessions").waitFor({ state: "visible", timeout: 5000 });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  }, 90_000);

  it("browses layered skills, live-validates a draft, and saves a workspace skill", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-skills-"));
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      bundledSkillsDir: bundled,
      homeDir: home,
      approvalTimeoutMs: 8000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });

    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    await page.getByRole("switch", { name: "Enable Skill self-modification" }).click();
    await page.getByRole("switch", { name: "Disable Skill self-modification" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
    const skillCard = page.locator("[data-capability-group]").filter({
      has: page.getByRole("switch", { name: "Disable Skill self-modification" }),
    });
    await skillCard.locator("select").selectOption("allow");

    const rail = page.getByRole("navigation", { name: "Console sections" });
    await rail.getByRole("link", { name: "Skills" }).click();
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

    expect(pageErrors).toEqual([]);
  }, 90_000);

  it("renders the Persistent Run card and wires Start, Pause, and Stop", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-persistent-"));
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
    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider,
      model: "ui-persistent-model",
      approvalTimeoutMs: 5000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });
    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    const card = page.locator("#persistent");
    await card.getByText("Persistent Run", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await card.getByPlaceholder("Outcome").fill("Write a status note");
    await card.getByPlaceholder("Verification").fill("note exists");
    await card.getByPlaceholder("Constraints").fill("workspace only");
    await card.getByPlaceholder("Boundaries").fill("no network");
    await card.getByPlaceholder("Stop when").fill("note written");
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
    await card.getByText("stopped", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    release?.();
    expect(pageErrors).toEqual([]);
  }, 60_000);

  it("opens the Improve panel, inspects untrusted evidence, and approves then rolls back a candidate", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-improve-"));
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider,
      model: "ui-improve-model",
      approvalTimeoutMs: 5000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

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

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });
    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    const rail = page.getByRole("navigation", { name: "Console sections" });
    await rail.getByRole("link", { name: "Improve" }).click();
    const panel = page.locator("#improve");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await panel.getByRole("heading", { name: "Improve" }).waitFor({ state: "visible" });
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
    await panel.getByRole("button", { name: "Approve" }).click();
    await page.locator("[data-improve-shadow]").waitFor({ state: "visible", timeout: 10000 });
    expect(fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8")).toBe(
      candidateSkill
    );
    await page.locator("[data-improve-shadow]").getByRole("button", { name: "Rollback" }).click();
    await expect
      .poll(() => fs.readFileSync(path.join(workspace!, "skills", "foo", "SKILL.md"), "utf8"))
      .toBe(baseline);
    expect(pageErrors).toEqual([]);
  }, 90_000);

  it("opens the Workflows & VCS panel, runs a workflow, and inspects a worktree diff", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-workflows-"));
    const git = (args: string[]) =>
      execFileSync("git", ["-C", workspace!, ...args], {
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      approvalTimeoutMs: 5000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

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

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });
    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    const rail = page.getByRole("navigation", { name: "Console sections" });
    await rail.getByRole("link", { name: "Workflows & VCS" }).click();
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
    await panel.locator("[data-workflow-inputs='json']").fill('{"message":"hello"}');
    await panel.getByRole("button", { name: "Validate" }).click();
    await panel.getByRole("button", { name: "Run" }).click();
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
      /capability and explicit human approval/i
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
    await expect
      .poll(async () => panel.locator("[data-worktree-run='run_ui']").count())
      .toBe(0);
    expect(pageErrors).toEqual([]);
  }, 90_000);

  it("renders Phase 6 panels from gateway data and switches their tabs", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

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

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-phase6-"));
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

    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider: {
        id: "ui-phase6-provider",
        complete: async () => ({ content: "scheduled digest ready", toolCalls: [] }),
      },
      model: "ui-phase6-model",
      approvalTimeoutMs: 30000,
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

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

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });
    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    const rail = page.getByRole("navigation", { name: "Console sections" });
    await rail.getByRole("link", { name: "Providers & Media" }).click();
    const providers = page.locator("#providers");
    await providers.getByRole("heading", { name: "Providers & Media" }).waitFor({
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

    await rail.getByRole("link", { name: "External Channels" }).click();
    const channels = page.locator("#channels");
    await channels.getByRole("heading", { name: "External Channels" }).waitFor({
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
    await approval.getByRole("button", { name: "Approve" }).click();
    await pendingSend;
    await channels.getByRole("button", { name: "Refresh" }).click();
    await channels.getByRole("tab", { name: "Delivery receipts" }).click();
    await expect
      .poll(async () => channels.locator("[data-channel-receipt]").count())
      .toBeGreaterThan(0);
    await channels.getByRole("tab", { name: "Channels" }).click();
    await channels.locator("[data-channel-id='ops-hook']").waitFor({ state: "visible" });

    await rail.getByRole("link", { name: "Scheduler History" }).click();
    const history = page.locator("#history");
    await history.getByRole("heading", { name: "Scheduler History" }).waitFor({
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
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    await new Promise<void>((resolve) => hook.close(() => resolve()));
  }, 90_000);

  it("renders Phase 7 agent, signed-index, and observability panels from gateway data", async () => {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(
      true
    );

    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ui-phase7-"));
    const gatewayHandle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      provider: {
        id: "ui-phase7-provider",
        complete: async () => ({
          content: "phase 7 smoke",
          toolCalls: [],
          usage: { promptTokens: 16, completionTokens: 4, totalTokens: 20 },
        }),
      },
      model: "ui-phase7-model",
      integrityCheckIntervalMs: 0,
    });
    gateway = gatewayHandle;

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

    staticServer = await startStaticServer();
    browser = await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayHandle.port);
    await page.goto(staticServer.url, { waitUntil: "domcontentloaded" });
    await page.locator("#gateway-token").fill(TOKEN);
    await page.getByRole("button", { name: /Open console/i }).click();
    await page.getByText("gateway online", { exact: true }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    await dismissWizardIfOpen(page);

    const rail = page.getByRole("navigation", { name: "Console sections" });
    await rail.getByRole("link", { name: "Multi-Agent Routing & Messaging" }).click();
    const agents = page.locator("#agents");
    await agents
      .getByRole("heading", { name: "Multi-Agent Routing & Messaging" })
      .waitFor({ state: "visible", timeout: 5000 });
    await agents.locator("[data-agent-id='alpha']").waitFor({ state: "visible" });
    expect(await agents.locator("[data-agent-skills='alpha']").innerText()).toContain(
      "release-notes"
    );
    expect(await agents.locator("[data-agent-grants='alpha']").innerText()).toContain(
      "filesystem.readWorkspace"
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

    await rail.getByRole("link", { name: "Signed Index & Skill Importers" }).click();
    const indexes = page.locator("#indexes");
    await indexes
      .getByRole("heading", { name: "Signed Index & Skill Importers" })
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

    await rail.getByRole("link", { name: "Observability" }).click();
    const observe = page.locator("#observe");
    await observe.getByRole("heading", { name: "Observability" }).waitFor({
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

    await rail.getByRole("link", { name: "Multi-Agent Routing & Messaging" }).click();
    await agents.getByRole("heading", { name: "Multi-Agent Routing & Messaging" }).waitFor({
      state: "visible",
    });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  }, 90_000);
});

async function connectSmokeRpc(
  port: number,
  token: string
): Promise<
  ((method: string, params?: Record<string, unknown>) => Promise<unknown>) & {
    close: () => void;
  }
> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("UI smoke RPC connection failed.")));
  });
  let nextId = 1;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(String(event.data)) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    if (typeof msg.id !== "number" || !pending.has(msg.id)) return;
    const call = pending.get(msg.id)!;
    pending.delete(msg.id);
    if (msg.error) call.reject(new Error(msg.error.message ?? "RPC failed"));
    else call.resolve(msg.result);
  });
  const rpc = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  return Object.assign(rpc, {
    close: () => ws.close(),
  });
}

