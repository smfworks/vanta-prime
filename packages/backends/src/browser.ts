import fs from "node:fs";
import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
} from "playwright-core";
import { hostMatchesAllowlist, scrubSecrets } from "@vanta-prime/policy";

export const BROWSER_NAVIGATION_TIMEOUT_MS = 15_000;
export const BROWSER_ACTION_TIMEOUT_MS = 5_000;
export const BROWSER_LAUNCH_TIMEOUT_MS = 15_000;
export const BROWSER_MAX_REDIRECTS = 5;
export const BROWSER_MAX_PAGE_TEXT_CHARS = 12_000;
export const BROWSER_MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const BROWSER_MAX_SESSIONS = 4;
export const BROWSER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const BROWSER_MAX_URL_CHARS = 2_048;
export const BROWSER_MAX_BLOCKED_REQUESTS = 50;
export const BROWSER_MAX_BLOCKED_REQUEST_CHARS = 4_000;
export const BROWSER_MAX_ERROR_CHARS = 4_000;
export const BROWSER_MAX_SELECTOR_CHARS = 512;
export const BROWSER_MAX_TYPE_CHARS = 4_000;
export const BROWSER_VIEWPORT = { width: 1280, height: 720 } as const;
export const BROWSER_CHROMIUM_PATH = "/usr/sbin/chromium";

const PRIVATE_NETWORK = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["255.255.255.255", 32],
] as const) {
  PRIVATE_NETWORK.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
] as const) {
  PRIVATE_NETWORK.addSubnet(address, prefix, "ipv6");
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

export function selectBlockedEntry(
  blocked: readonly string[],
  target: URL
): string | undefined {
  return selectBlockedNavigationError(blocked, target);
}

/**
 * Attribute a blocked proxy request to a navigation only when it matches the
 * navigation URL/host. Unrelated background CONNECT traffic must not poison
 * an otherwise successful or independently failed navigation.
 */
export function selectBlockedNavigationError(
  blocked: readonly string[],
  target: URL
): string | undefined {
  if (blocked.length === 0) return undefined;
  const href = scrubSecrets(target.toString());
  const exact = blocked.find((entry) => {
    const space = entry.indexOf(" ");
    return space > 0 && entry.slice(space + 1).startsWith(`${href}: `);
  });
  if (exact) return exact;

  const marker = `//${target.host}${target.pathname}`;
  const pathMatch = blocked.find((entry) => {
    const index = entry.indexOf(marker);
    if (index === -1) return false;
    const next = entry[index + marker.length];
    return (
      next === undefined ||
      next === "?" ||
      next === ":" ||
      next === "/" ||
      next === "#" ||
      next === " "
    );
  });
  if (pathMatch) return pathMatch;

  const authority = scrubSecrets(target.host);
  return blocked.find((entry) => entry.startsWith(`CONNECT ${authority}:`));
}

function parseHttpUrl(raw: string): URL | undefined {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed;
  } catch {
    // Ignore non-navigation URLs such as about:blank.
  }
  return undefined;
}

function selectNavigationBlock(
  blocked: readonly string[],
  requested: URL,
  currentUrl?: string
): string | undefined {
  const direct = selectBlockedNavigationError(blocked, requested);
  if (direct) return direct;
  const landed = currentUrl ? parseHttpUrl(currentUrl) : undefined;
  if (!landed) return undefined;
  if (landed.toString() === requested.toString()) return undefined;
  return selectBlockedNavigationError(blocked, landed);
}

export function sanitizeBlockedRequests(entries: readonly string[]): string[] {
  const out: string[] = [];
  let remaining = BROWSER_MAX_BLOCKED_REQUEST_CHARS;
  for (const entry of entries.slice(0, BROWSER_MAX_BLOCKED_REQUESTS)) {
    if (remaining <= 0) break;
    const scrubbed = scrubSecrets(entry);
    const piece = scrubbed.slice(0, remaining);
    out.push(piece);
    remaining -= piece.length;
  }
  return out;
}

function isPrivateAddress(address: string): boolean {
  const bare = stripIpv6Brackets(address);
  const family = net.isIP(bare);
  if (family === 4) return PRIVATE_NETWORK.check(bare, "ipv4");
  if (family === 6) {
    const lower = bare.toLowerCase();
    if (lower.startsWith("::ffff:")) {
      const mapped = lower.slice("::ffff:".length);
      if (net.isIP(mapped) === 4) return PRIVATE_NETWORK.check(mapped, "ipv4");
    }
    return PRIVATE_NETWORK.check(bare, "ipv6");
  }
  return false;
}

function isBlockedHostname(host: string): boolean {
  const lower = stripIpv6Brackets(host).toLowerCase();
  return (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata"
  );
}

function parseBrowserUrl(raw: string): URL {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("URL is required.");
  }
  if (raw.length > BROWSER_MAX_URL_CHARS) {
    throw new Error(`URL is longer than ${BROWSER_MAX_URL_CHARS} characters.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Unable to parse URL '${scrubSecrets(raw)}'.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Browser automation supports only http and https URLs.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Browser URLs must not contain embedded credentials.");
  }
  if (!parsed.hostname) throw new Error("URL must include a hostname.");
  return parsed;
}

function validateCssSelector(selector: string): string {
  if (typeof selector !== "string" || selector.trim().length === 0) {
    throw new Error("A CSS selector is required.");
  }
  if (selector.length > BROWSER_MAX_SELECTOR_CHARS) {
    throw new Error(`CSS selector is longer than ${BROWSER_MAX_SELECTOR_CHARS} characters.`);
  }
  if (
    /^(xpath|text|role|alt|title|testid|nth|internal)=/i.test(selector) ||
    selector.startsWith("//") ||
    selector.includes(">>") ||
    selector.includes("\0")
  ) {
    throw new Error("Only CSS selectors are supported.");
  }
  return `css=${selector}`;
}

function redirectCount(request: Request): number {
  let count = 0;
  let previous = request.redirectedFrom();
  while (previous) {
    count += 1;
    if (count > BROWSER_MAX_REDIRECTS + 1) break;
    previous = previous.redirectedFrom();
  }
  return count;
}

async function lookupAddresses(hostname: string): Promise<string[]> {
  const bare = stripIpv6Brackets(hostname);
  if (net.isIP(bare)) return [bare];
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`DNS lookup timed out for '${hostname}'.`)), 2500);
  });
  try {
    const records = await Promise.race([
      dns.lookup(bare, { all: true, verbatim: true }),
      timeout,
    ]);
    return records.map((record) => record.address);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("DNS lookup timed out")) throw err;
    throw new Error(`DNS lookup failed for '${hostname}'.`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface AllowedBrowserTarget {
  url: URL;
  address: string;
}

async function resolveAllowedBrowserTarget(
  raw: string,
  allowlist: readonly string[],
  allowPrivateNetwork: boolean
): Promise<AllowedBrowserTarget> {
  const parsed = parseBrowserUrl(raw);
  if (allowlist.length === 0) {
    throw new Error("Outbound network allowlist is empty.");
  }
  const host = stripIpv6Brackets(parsed.hostname);
  if (!hostMatchesAllowlist(host, allowlist)) {
    throw new Error(`Host '${host}' is not in the outbound domain allowlist.`);
  }
  if (!allowPrivateNetwork && isBlockedHostname(host)) {
    throw new Error(`Host '${host}' is blocked as a local or internal address.`);
  }
  const addresses = await lookupAddresses(host);
  if (addresses.length === 0) {
    throw new Error(`Host '${host}' did not resolve to an address.`);
  }
  if (!allowPrivateNetwork) {
    const blocked = addresses.find((address) => isPrivateAddress(address));
    if (blocked) {
      throw new Error(`Host '${host}' resolves to blocked address '${blocked}'.`);
    }
  }
  return { url: parsed, address: addresses[0] };
}

interface SessionProxyOptions {
  getAllowlist: () => readonly string[];
  allowPrivateNetwork: boolean;
  onBlocked: (entry: string) => void;
}

class SessionProxy {
  private server: http.Server | undefined;
  private readonly sockets = new Set<Duplex>();
  private listenPort = 0;

  constructor(private readonly options: SessionProxyOptions) {}

  get url(): string {
    if (!this.server || this.listenPort === 0) {
      throw new Error("Browser proxy has not started.");
    }
    return `http://127.0.0.1:${this.listenPort}`;
  }

  async start(): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server = server;
    server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    server.on("connect", (req, socket, head) => {
      void this.handleConnect(req, socket, head);
    });
    server.on("clientError", (_err, socket) => {
      if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      else socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server.once("error", onError);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", onError);
        const address = server.address();
        if (address && typeof address === "object") this.listenPort = address.port;
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  }

  private recordBlock(method: string, raw: string, err: unknown): string {
    const reason = err instanceof Error ? err.message : String(err);
    const safeReason = scrubSecrets(reason).slice(0, BROWSER_MAX_ERROR_CHARS);
    const safeRaw = scrubSecrets(raw).slice(0, BROWSER_MAX_ERROR_CHARS);
    this.options.onBlocked(
      `${method} ${safeRaw}: ${safeReason}`.slice(
        0,
        BROWSER_MAX_BLOCKED_REQUEST_CHARS
      )
    );
    return safeReason;
  }

  private async handleHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = req.method ?? "GET";
    const raw =
      req.url && /^https?:\/\//i.test(req.url)
        ? req.url
        : `http://${req.headers.host ?? ""}${req.url ?? "/"}`;
    let target: AllowedBrowserTarget;
    try {
      target = await resolveAllowedBrowserTarget(
        raw,
        this.options.getAllowlist(),
        this.options.allowPrivateNetwork
      );
    } catch (err) {
      const reason = this.recordBlock(method, raw, err);
      if (!res.headersSent) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      }
      res.end(`Blocked: ${reason}`);
      return;
    }

    const parsed = target.url;
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: parsed.host };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request(
      {
        host: target.address,
        port: Number(parsed.port || 80),
        method,
        path: `${parsed.pathname}${parsed.search}`,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      }
    );
    upstream.setTimeout(10_000, () => {
      upstream.destroy(new Error("Upstream request timed out."));
    });
    upstream.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`Upstream error: ${err instanceof Error ? err.message : String(err)}`);
    });
    req.pipe(upstream);
  }

  private async handleConnect(
    req: http.IncomingMessage,
    clientSocket: Duplex,
    head: Buffer
  ): Promise<void> {
    const authority = req.url ?? "";
    const raw = `https://${authority}/`;
    let target: AllowedBrowserTarget;
    try {
      target = await resolveAllowedBrowserTarget(
        raw,
        this.options.getAllowlist(),
        this.options.allowPrivateNetwork
      );
    } catch (err) {
      const reason = this.recordBlock("CONNECT", authority, err);
      clientSocket.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(reason)}\r\nConnection: close\r\n\r\n${reason}`
      );
      return;
    }

    const port = Number(target.url.port || 443);
    const upstream = net.connect({ host: target.address, port });
    let established = false;
    upstream.setTimeout(10_000, () => {
      upstream.destroy(new Error("CONNECT timed out."));
    });
    upstream.once("connect", () => {
      established = true;
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      if (!established) {
        clientSocket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      } else {
        clientSocket.destroy();
      }
    });
    clientSocket.on("error", () => upstream.destroy());
  }
}

export interface BrowserAutomationOptions {
  workspaceRoot: string;
  getNetworkAllowlist: () => readonly string[];
  executablePath?: string;
  allowPrivateNetwork?: boolean;
  maxSessions?: number;
  idleTimeoutMs?: number;
}

interface BrowserSession {
  context: BrowserContext;
  page: Page;
  lastUsed: number;
  tail: Promise<void>;
  blocked: string[];
  proxy: SessionProxy;
  redirectError?: string;
}

export interface BrowserPageSummary {
  url: string;
  title: string;
  status: number | null;
  text: string;
  truncated: boolean;
  blockedRequests: string[];
}

interface BrowserWindowInfo {
  url: string;
  title: string;
  blockedRequests: string[];
}

export class BrowserAutomation {
  private readonly workspaceRoot: string;
  private readonly getNetworkAllowlist: () => readonly string[];
  private readonly executablePath: string;
  private readonly allowPrivateNetwork: boolean;
  private readonly maxSessions: number;
  private readonly idleTimeoutMs: number;
  private browser: Browser | undefined;
  private readonly sessions = new Map<string, BrowserSession>();

  constructor(options: BrowserAutomationOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.getNetworkAllowlist = options.getNetworkAllowlist;
    this.executablePath =
      options.executablePath ?? process.env.VANTA_CHROMIUM ?? BROWSER_CHROMIUM_PATH;
    this.allowPrivateNetwork = options.allowPrivateNetwork ?? false;
    this.maxSessions = options.maxSessions ?? BROWSER_MAX_SESSIONS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? BROWSER_IDLE_TIMEOUT_MS;
  }

  async navigate(sessionId: string, rawUrl: string): Promise<BrowserPageSummary> {
    const parsed = parseBrowserUrl(rawUrl);
    const session = await this.getOrCreateSession(sessionId);
    return this.run(sessionId, BROWSER_NAVIGATION_TIMEOUT_MS, async (current) => {
      current.blocked.length = 0;
      try {
        const response = await current.page.goto(parsed.toString(), {
          waitUntil: "domcontentloaded",
          timeout: BROWSER_NAVIGATION_TIMEOUT_MS,
        });
        const blocked = selectNavigationBlock(
          current.blocked,
          parsed,
          current.page.url()
        );
        if (blocked) {
          throw new Error(`Browser navigation blocked: ${blocked}`);
        }
        return this.readPageSummary(current, response?.status() ?? null);
      } catch (err) {
        if (current.redirectError) {
          throw new Error(current.redirectError);
        }
        const landed = current.page.url();
        await current.page.goto("about:blank", { timeout: 2000 }).catch(() => {});
        const blocked = selectNavigationBlock(current.blocked, parsed, landed);
        if (blocked) {
          throw new Error(`Browser navigation blocked: ${blocked}`);
        }
        throw err;
      }
    });
  }

  async click(sessionId: string, selector: string): Promise<BrowserWindowInfo> {
    const css = validateCssSelector(selector);
    return this.run(sessionId, BROWSER_ACTION_TIMEOUT_MS, async (session) => {
      session.blocked.length = 0;
      await session.page.locator(css).click({ timeout: BROWSER_ACTION_TIMEOUT_MS });
      const info = await this.readWindowInfo(session);
      return info;
    });
  }

  async type(sessionId: string, selector: string, text: string): Promise<BrowserWindowInfo> {
    const css = validateCssSelector(selector);
    if (typeof text !== "string" || text.length > BROWSER_MAX_TYPE_CHARS) {
      throw new Error(`Text must be a string of at most ${BROWSER_MAX_TYPE_CHARS} characters.`);
    }
    return this.run(sessionId, BROWSER_ACTION_TIMEOUT_MS, async (session) => {
      session.blocked.length = 0;
      await session.page.locator(css).fill(text, { timeout: BROWSER_ACTION_TIMEOUT_MS });
      return this.readWindowInfo(session);
    });
  }

  async pageText(sessionId: string): Promise<BrowserPageSummary> {
    return this.run(sessionId, BROWSER_ACTION_TIMEOUT_MS, async (session) => {
      session.blocked.length = 0;
      return this.readPageSummary(session, null);
    });
  }

  async screenshot(sessionId: string): Promise<Buffer> {
    return this.run(sessionId, BROWSER_ACTION_TIMEOUT_MS, async (session) => {
      session.blocked.length = 0;
      const buffer = await session.page.screenshot({
        type: "png",
        fullPage: false,
        animations: "disabled",
        timeout: BROWSER_ACTION_TIMEOUT_MS,
      });
      if (buffer.byteLength > BROWSER_MAX_SCREENSHOT_BYTES) {
        throw new Error(
          `Screenshot is larger than ${BROWSER_MAX_SCREENSHOT_BYTES} bytes.`
        );
      }
      return buffer;
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.closeSessionInternal(sessionId);
  }

  async close(): Promise<void> {
    const ids = [...this.sessions.keys()];
    for (const id of ids) await this.closeSessionInternal(id);
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = undefined;
    }
  }

  private async closeSessionInternal(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    await session.context.close().catch(() => {});
    await session.proxy.close().catch(() => {});
  }

  private async getOrCreateSession(sessionId: string): Promise<BrowserSession> {
    if (sessionId.length === 0) throw new Error("Browser session id is required.");
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing;
    }

    this.pruneIdleSessions();
    if (this.sessions.size >= this.maxSessions) {
      throw new Error(`Maximum of ${this.maxSessions} concurrent browser sessions reached.`);
    }
    if (!fs.existsSync(this.executablePath)) {
      throw new Error(
        `Chromium executable not found at '${this.executablePath}'. Set VANTA_CHROMIUM to a Chromium path.`
      );
    }

    if (!this.browser || !this.browser.isConnected()) {
      this.browser = await chromium.launch({
        executablePath: this.executablePath,
        headless: true,
        chromiumSandbox: true,
        timeout: BROWSER_LAUNCH_TIMEOUT_MS,
        args: [
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-features=AutofillServerCommunication",
          "--disable-sync",
          "--disable-default-apps",
          "--no-first-run",
        ],
      });
    }

    const blocked: string[] = [];
    const proxy = new SessionProxy({
      getAllowlist: () => this.getNetworkAllowlist(),
      allowPrivateNetwork: this.allowPrivateNetwork,
      onBlocked: (entry) => {
        if (blocked.length >= BROWSER_MAX_BLOCKED_REQUESTS) return;
        blocked.push(entry.slice(0, BROWSER_MAX_BLOCKED_REQUEST_CHARS));
      },
    });
    await proxy.start();
    let context: BrowserContext;
    try {
      context = await this.browser.newContext({
        acceptDownloads: false,
        serviceWorkers: "block",
        viewport: BROWSER_VIEWPORT,
        ignoreHTTPSErrors: false,
        proxy: { server: proxy.url, bypass: "<-loopback>" },
      });
    } catch (err) {
      await proxy.close().catch(() => {});
      throw err;
    }
    context.setDefaultTimeout(BROWSER_ACTION_TIMEOUT_MS);
    context.setDefaultNavigationTimeout(BROWSER_NAVIGATION_TIMEOUT_MS);
    const page = await context.newPage();
    page.setDefaultTimeout(BROWSER_ACTION_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(BROWSER_NAVIGATION_TIMEOUT_MS);
    page.on("dialog", (dialog) => {
      void dialog.dismiss().catch(() => {});
    });

    const session: BrowserSession = {
      context,
      page,
      lastUsed: Date.now(),
      tail: Promise.resolve(),
      blocked,
      proxy,
    };
    page.on("request", (request) => {
      if (
        redirectCount(request) > BROWSER_MAX_REDIRECTS &&
        !session.redirectError
      ) {
        session.redirectError = `Redirect limit exceeded (max ${BROWSER_MAX_REDIRECTS}).`;
        void this.closeSessionInternal(sessionId);
      }
    });
    this.sessions.set(sessionId, session);
    return session;
  }

  private async run<T>(
    sessionId: string,
    timeoutMs: number,
    fn: (session: BrowserSession) => Promise<T>
  ): Promise<T> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error("No active browser page. Call browser_navigate first.");
    }

    const previous = session.tail;
    let release: () => void = () => {};
    session.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    session.lastUsed = Date.now();
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Browser action timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
      });
      return await Promise.race([fn(session), timeout]);
    } catch (err) {
      if (timedOut) await this.closeSessionInternal(sessionId);
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(scrubSecrets(message).slice(0, BROWSER_MAX_ERROR_CHARS));
    } finally {
      if (timer) clearTimeout(timer);
      release();
      session.lastUsed = Date.now();
    }
  }

  private async readWindowInfo(session: BrowserSession): Promise<BrowserWindowInfo> {
    const title = await session.page.title().catch(() => "");
    return {
      url: scrubSecrets(session.page.url()),
      title: scrubSecrets(title).slice(0, 300),
      blockedRequests: sanitizeBlockedRequests(session.blocked),
    };
  }

  private async readPageSummary(
    session: BrowserSession,
    status: number | null
  ): Promise<BrowserPageSummary> {
    const info = await this.readWindowInfo(session);
    let rawText = "";
    try {
      rawText = await session.page
        .locator("body")
        .innerText({ timeout: BROWSER_ACTION_TIMEOUT_MS });
    } catch {
      rawText = "";
    }
    const normalized = scrubSecrets(rawText.replaceAll("\0", "").replace(/\r\n/g, "\n"));
    const truncated = normalized.length > BROWSER_MAX_PAGE_TEXT_CHARS;
    return {
      url: info.url,
      title: info.title,
      status,
      text: truncated ? normalized.slice(0, BROWSER_MAX_PAGE_TEXT_CHARS) : normalized,
      truncated,
      blockedRequests: info.blockedRequests,
    };
  }

  private pruneIdleSessions(): void {
    const cutoff = Date.now() - this.idleTimeoutMs;
    for (const [id, session] of this.sessions) {
      if (session.lastUsed < cutoff) {
        void this.closeSessionInternal(id);
      }
    }
  }
}
