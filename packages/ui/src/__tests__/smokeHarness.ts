import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect } from "vitest";
import { createGateway, type GatewayHandle } from "@vanta-prime/gateway";

export const TOKEN = "ui-smoke-gateway-token-0123456789";
export const SMOKE_ENABLED = process.env.VANTA_UI_SMOKE === "1";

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

export function startStaticServer(): Promise<{ url: string; close: () => Promise<void> }> {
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

/** Owns everything one smoke test starts, so afterEach can always clean up. */
export class SmokeRun {
  private workspaces: string[] = [];
  private gateways: GatewayHandle[] = [];
  private servers: Array<{ close: () => Promise<void> }> = [];
  private browser: Browser | null = null;

  workspace(name: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vp-ui-${name}-`));
    this.workspaces.push(dir);
    return dir;
  }

  async gateway(
    options: { workspaceRoot: string } & Partial<Parameters<typeof createGateway>[0]>
  ): Promise<GatewayHandle> {
    const handle = await createGateway({
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      approvalTimeoutMs: 5000,
      integrityCheckIntervalMs: 0,
      ...options,
    });
    this.gateways.push(handle);
    return handle;
  }

  async closeGateway(handle: GatewayHandle): Promise<void> {
    const index = this.gateways.indexOf(handle);
    if (index < 0) return;
    await handle.close();
    this.gateways.splice(index, 1);
  }

  private async newPage(): Promise<Page> {
    expect(CHROMIUM, "Set VANTA_CHROMIUM to a Chromium executable.").toBeTruthy();
    expect(fs.existsSync(path.join(distDir, "index.html")), "Run the UI build first.").toBe(true);
    this.browser ??= await chromium.launch({
      executablePath: CHROMIUM!,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    return this.browser.newPage({ viewport: { width: 1440, height: 900 } });
  }

  /**
   * Opens the console that the gateway itself serves, the way `vanta console`
   * does. `prepare` runs before the first navigation.
   */
  async servedPage(
    gatewayPort: number,
    fragment = `#token=${encodeURIComponent(TOKEN)}`,
    prepare?: (page: Page) => Promise<void> | void
  ): Promise<Page> {
    const page = await this.newPage();
    await prepare?.(page);
    await page.goto(`http://127.0.0.1:${gatewayPort}/${fragment}`, {
      waitUntil: "domcontentloaded",
    });
    return page;
  }

  /** Opens the built console with the given gateway port as its default address. */
  async page(gatewayPort: number, hash = ""): Promise<Page> {
    const server = await startStaticServer();
    this.servers.push(server);
    const page = await this.newPage();
    await page.addInitScript((port: number) => {
      (
        window as typeof window & { __VANTA_GATEWAY_PORT__?: number }
      ).__VANTA_GATEWAY_PORT__ = port;
    }, gatewayPort);
    await page.goto(`${server.url}${hash}`, { waitUntil: "domcontentloaded" });
    return page;
  }

  async cleanup(): Promise<void> {
    await this.browser?.close();
    this.browser = null;
    for (const gateway of this.gateways.splice(0)) await gateway.close().catch(() => undefined);
    for (const server of this.servers.splice(0)) await server.close();
    for (const dir of this.workspaces.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

export function collectErrors(page: Page): { page: string[]; console: string[] } {
  const errors = { page: [] as string[], console: [] as string[] };
  page.on("pageerror", (error) => errors.page.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.console.push(msg.text());
  });
  return errors;
}

export async function waitForConnection(
  page: Page,
  phase: "online" | "reconnecting",
  timeout = 10_000
): Promise<void> {
  await page.locator(`[data-connection="${phase}"]`).first().waitFor({ state: "visible", timeout });
}

export async function submitToken(page: Page, token = TOKEN): Promise<void> {
  await page.locator("#gateway-token").fill(token);
  await page.getByRole("button", { name: /Open console|Retry/ }).click();
}

export async function dismissWizardIfOpen(page: Page): Promise<void> {
  const wizard = page.getByRole("dialog", { name: "Setup Wizard" });
  // The wizard opens by itself once settings load, so give it a moment.
  await wizard.waitFor({ state: "visible", timeout: 1500 }).catch(() => undefined);
  if (await wizard.isVisible()) {
    await page.getByRole("button", { name: "Dismiss setup wizard" }).click();
    await wizard.waitFor({ state: "hidden", timeout: 10_000 });
  }
}

export async function signIn(page: Page): Promise<void> {
  await submitToken(page);
  await waitForConnection(page, "online");
  await dismissWizardIfOpen(page);
}

/** Navigates by URL hash, for example gotoRoute(page, "activity/audit"). */
export async function gotoRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/${route}`);
  const view = route.startsWith("chat") ? "chat/conversation" : route;
  await page.locator(`main[data-route="${view}"]`).waitFor({ state: "visible", timeout: 5000 });
}

export async function confirmDialog(page: Page, title: string, action: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: title });
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  await dialog.getByRole("button", { name: action, exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 5000 });
}

/** Chooses Off, Ask me or Allow and waits until the gateway has saved it. */
export async function setPermission(
  page: Page,
  capability: string,
  mode: "Off" | "Ask me" | "Allow"
): Promise<void> {
  const choice = page
    .getByRole("radiogroup", { name: `Permission for ${capability}` })
    .getByRole("radio", { name: mode, exact: true });
  await choice.click();
  await expect.poll(() => choice.getAttribute("aria-checked")).toBe("true");
}

export async function connectSmokeRpc(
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

export async function probeBotCapabilities(page: Page, status: 200 | 404 | 503) {
  const path = "**/api/bots/v1/capabilities";
  let release: () => void = () => {};
  if (status !== 200) {
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(path, async route => {
      await gate;
      await route.fulfill({
        status, json: {}, headers: { "access-control-allow-origin": "*" },
      });
    });
  }
  const probe = page.waitForResponse(path);
  const input = page.getByPlaceholder("Give Vanta Prime a task…");
  try {
    await signIn(page);
    await gotoRoute(page, "chat");
    if (status === 503) await input.fill("Draft while discovery is pending");
  } finally {
    release();
  }
  const response = await probe;
  expect(response.status()).toBe(status);
  if (status === 200) expect(await response.json()).toMatchObject({
    apiVersion: "vanta.bots/v1", features: { profiles: true },
  });
  if (status === 503) expect(await input.inputValue()).toBe("Draft while discovery is pending");
}

export async function smokeBotClient(page: Page) {
  const { BotClient } = await import("../botClient.js");
  const client = new BotClient(new URL(page.url()).origin, TOKEN, async (url, init) => {
    const response = await page.evaluate(
      async (request) => {
        const result = await fetch(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body,
          redirect: "error",
        });
        return { status: result.status, body: await result.text() };
      },
      {
        url,
        method: init.method,
        headers: init.headers as Record<string, string>,
        body: init.body as string | undefined,
      }
    );
    return new Response(response.body, {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  });
  expect(await client.discover(true)).toMatchObject({
    state: "available",
    capabilities: { features: { execution: true } },
  });
  return client;
}

export async function openPolishFixture(smoke: SmokeRun, theme: "dark" | "light") {
  const { port } = await smoke.gateway({
    workspaceRoot: smoke.workspace("console"),
    provider: { id: "fixture", complete: async () => ({ content: "Ready", toolCalls: [] }) },
  });
  const page = await smoke.servedPage(port, undefined, (fresh) =>
    fresh.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
  );
  await waitForConnection(page, "online");
  await dismissWizardIfOpen(page);
  const client = await smokeBotClient(page);
  await client.call("bots.create", {
    operationId: "review", templateId: "code-reviewer",
    profile: { id: "review", name: "Code Reviewer" },
  });
  await page.getByRole("navigation", { name: "Bot rail" }).waitFor();
  return page;
}
