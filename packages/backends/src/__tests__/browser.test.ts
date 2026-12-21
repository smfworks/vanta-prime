import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BrowserAutomation,
  BROWSER_CHROMIUM_PATH,
  sanitizeBlockedRequests,
  selectBlockedEntry,
  selectBlockedNavigationError,
} from "../browser.js";

const executablePath = process.env.VANTA_CHROMIUM ?? BROWSER_CHROMIUM_PATH;
const hasChromium = fs.existsSync(executablePath);
const describeBrowser = hasChromium ? describe : describe.skip;

let server: http.Server;
let baseUrl: string;
let workspace: string;
let browser: BrowserAutomation;

beforeAll(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-browser-"));
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html>
        <html><head><title>Alpha Page</title></head><body>
        <h1>Alpha</h1>
        <input id="name" />
        <button id="go" onclick="document.getElementById('out').textContent = document.getElementById('name').value + ' clicked'">Go</button>
        <div id="out">ready</div>
        <p>API_KEY=supersecretvalue123456</p>
        </body></html>`);
      return;
    }
    if (url.pathname === "/final") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><head><title>Final</title></head><body><p>Final page</p></body></html>");
      return;
    }
    if (url.pathname === "/long-title") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><head><title>${"a".repeat(270)} access_token=supersecretvalue123456</title></head><body>long title</body></html>`);
      return;
    }
    if (url.pathname === "/redirect") {
      res.writeHead(302, { location: "/final" });
      res.end();
      return;
    }
    if (url.pathname === "/external") {
      res.writeHead(302, { location: `http://localhost:${(server.address() as { port: number }).port}/final` });
      res.end();
      return;
    }
    if (url.pathname === "/loop") {
      const step = Number(url.searchParams.get("n") ?? "0");
      res.writeHead(302, { location: `/loop?n=${step + 1}` });
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;
  browser = new BrowserAutomation({
    workspaceRoot: workspace,
    getNetworkAllowlist: () => ["127.0.0.1"],
    executablePath,
    allowPrivateNetwork: true,
  });
});

afterAll(async () => {
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(workspace, { recursive: true, force: true });
});

describeBrowser("browser automation confinement", () => {
  it("navigates, clicks, types, and scrubs page text", async () => {
    const page = await browser.navigate("session-1", `${baseUrl}/`);
    expect(page.title).toBe("Alpha Page");
    expect(page.text).toContain("Alpha");
    expect(page.text).not.toContain("supersecretvalue123456");
    expect(page.text).toContain("[REDACTED]");
    expect(page.blockedRequests.some((entry) => entry.includes("127.0.0.1"))).toBe(false);

    await browser.type("session-1", "#name", "hello");
    await browser.click("session-1", "#go");
    const after = await browser.pageText("session-1");
    expect(after.text).toContain("hello clicked");
  });

  it("follows allowed redirects and blocks disallowed hosts", async () => {
    const redirected = await browser.navigate("session-1", `${baseUrl}/redirect`);
    expect(redirected.url).toBe(`${baseUrl}/final`);
    expect(redirected.text).toContain("Final page");

    await expect(browser.navigate("session-1", `${baseUrl}/external`)).rejects.toThrow(/blocked/i);
  });

  it("rejects non-CSS selectors and non-HTTP URLs", async () => {
    await browser.navigate("session-1", `${baseUrl}/`);
    await expect(browser.click("session-1", "xpath=//button")).rejects.toThrow(/CSS selectors/);
    await expect(browser.navigate("session-1", "file:///etc/passwd")).rejects.toThrow(/http and https/);
    await expect(browser.navigate("session-1", "https://user:pass@example.com/")).rejects.toThrow(/credentials/);
  });

  it("caps redirect chains", async () => {
    await expect(browser.navigate("session-1", `${baseUrl}/loop?n=0`)).rejects.toThrow(/blocked|Redirect/i);
  });

  it("returns a PNG screenshot under the size cap", async () => {
    await browser.navigate("session-1", `${baseUrl}/`);
    const png = await browser.screenshot("session-1");
    expect(png.byteLength).toBeGreaterThan(1000);
    expect(png.byteLength).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it("scrubs secrets from blocked request logs and navigation errors", async () => {
    const port = new URL(baseUrl).port;
    const blockedUrl = `http://localhost:${port}/final?access_token=supersecretvalue123456`;
    const error = await browser.navigate("session-1", blockedUrl).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/blocked/i);
    expect(message).not.toContain("supersecretvalue123456");
    expect(message).toContain("[REDACTED]");
  });

  it("scrubs page titles before slicing them", async () => {
    const page = await browser.navigate("session-1", `${baseUrl}/long-title`);
    expect(page.title).toContain("access_token=[REDACTED]");
    expect(page.title).not.toContain("supersecretvalue123456");
    expect(page.title).not.toContain("supersec");
  });

  it("requires an allowlist at the request layer", async () => {
    const empty = new BrowserAutomation({
      workspaceRoot: workspace,
      getNetworkAllowlist: () => [],
      executablePath,
      allowPrivateNetwork: true,
    });
    try {
      await expect(empty.navigate("session-empty", `${baseUrl}/`)).rejects.toThrow(/blocked/i);
    } finally {
      await empty.close();
    }
  });
});

describe("blocked navigation error selection", () => {
  it("selects the requested URL entry instead of a late favicon block", () => {
    const target = new URL(
      "http://localhost:40161/final?access_token=supersecretvalue123456"
    );
    const targetEntry =
      "GET http://localhost:40161/final?access_token=[REDACTED]: Host 'localhost' is not in the outbound domain allowlist.";
    const faviconEntry =
      "GET http://localhost:40161/favicon.ico: Host 'localhost' is not in the outbound domain allowlist.";
    expect(selectBlockedEntry([targetEntry, faviconEntry], target)).toBe(targetEntry);
    expect(selectBlockedEntry([faviconEntry, targetEntry], target)).toBe(targetEntry);
  });

  it("ignores unrelated background CONNECT blocks", () => {
    const target = new URL("http://127.0.0.1:40161/");
    const autofill =
      "CONNECT content-autofill.googleapis.com:443: Host 'content-autofill.googleapis.com' is not in the outbound domain allowlist.";
    expect(selectBlockedNavigationError([autofill], target)).toBeUndefined();
    expect(selectBlockedEntry([autofill], target)).toBeUndefined();
  });
});

describe("blocked request sanitization", () => {
  it("scrubs secrets and caps entries and characters", () => {
    const entries = Array.from(
      { length: 60 },
      (_, i) => `GET https://example.com/${i}?access_token=supersecretvalue123456`
    );
    const sanitized = sanitizeBlockedRequests(entries);
    expect(sanitized.length).toBeLessThanOrEqual(50);
    expect(sanitized.length).toBeGreaterThan(0);
    expect(sanitized.join("").length).toBeLessThanOrEqual(4_000);
    expect(sanitized.join("")).not.toContain("supersecretvalue123456");
    expect(sanitized.join("")).toContain("[REDACTED]");
  });
});
