import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGateway } from "@vanta-prime/gateway";
import { runCli } from "../cli.js";
import { browserCommand } from "../console.js";
import { gatewayOrigin, isVantaHealth } from "../health.js";
import { layoutFor } from "../home.js";
import { isPidAlive, readPidFile } from "../proc.js";

const cleanups: Array<() => Promise<unknown> | unknown> = [];
let output = "";

beforeEach(() => {
  output = "";
  const capture = (chunk: unknown): boolean => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(capture as typeof process.stderr.write);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-console-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function initHome(): Promise<{ home: string; token: string }> {
  const home = path.join(tempDir(), "home");
  expect(await runCli(["init", "--home", home])).toBe(0);
  output = "";
  cleanups.push(() => runCli(["stop", "--force", "--home", home]));
  return { home, token: fs.readFileSync(path.join(home, "gateway.token"), "utf8").trim() };
}

/** Points both the CLI and any gateway it starts at a small console build. */
function useConsoleBuild(built = true): string {
  const dist = path.join(tempDir(), "dist");
  if (built) {
    fs.mkdirSync(dist);
    fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><head></head>console");
  }
  vi.stubEnv("VANTA_UI_DIST_DIR", dist);
  return dist;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startGateway(token: string): Promise<number> {
  const gateway = await createGateway({
    workspaceRoot: tempDir(),
    token,
    port: 0,
    integrityCheckIntervalMs: 0,
    skillWatch: false,
  });
  cleanups.push(() => gateway.close());
  return gateway.port;
}

function opener(result = true) {
  return vi.fn(async (_url: string) => result);
}

describe("vanta console", () => {
  it("reuses a running gateway and passes the token only in the URL fragment", async () => {
    useConsoleBuild();
    const { home, token } = await initHome();
    const port = await startGateway(token);
    const openBrowser = opener();

    expect(
      await runCli(["console", "--home", home, "--port", String(port)], { openBrowser }),
      output
    ).toBe(0);
    expect(openBrowser.mock.calls).toEqual([[`http://127.0.0.1:${port}/#token=${token}`]]);
    expect(output).toContain(`Opened the Operator Console at http://127.0.0.1:${port}/`);
    expect(output).not.toContain("Starting the gateway");
    expect(output).not.toContain(token);
    expect(readPidFile(layoutFor(home).pidPath)).toBeNull();
  });

  it("encodes tokens that contain reserved characters", async () => {
    useConsoleBuild();
    const { home } = await initHome();
    const token = "custom/token+with&reserved#chars=1";
    fs.writeFileSync(path.join(home, "gateway.token"), `${token}\n`, { mode: 0o600 });
    const port = await startGateway(token);
    const openBrowser = opener();
    await runCli(["console", "--home", home, "--port", String(port)], { openBrowser });
    expect(openBrowser.mock.calls[0]?.[0]).toBe(
      `http://127.0.0.1:${port}/#token=${encodeURIComponent(token)}`
    );
    expect(output).not.toContain(token);
    expect(output).not.toContain(encodeURIComponent(token));
  });

  it("starts a stopped gateway, then finds it again without --port", async () => {
    useConsoleBuild();
    const { home, token } = await initHome();
    const port = await freePort();
    const openBrowser = opener();

    const first = await runCli(["console", "--home", home, "--port", String(port), "--json"], {
      openBrowser,
    });
    expect(first, output).toBe(0);
    const payload = JSON.parse(output) as Record<string, unknown>;
    expect(payload).toMatchObject({
      ok: true,
      url: `http://127.0.0.1:${port}/`,
      opened: true,
      gatewayStarted: true,
      tokenPath: path.join(home, "gateway.token"),
    });
    expect(isPidAlive(payload.pid as number)).toBe(true);
    expect(output).not.toContain(token);
    expect(fs.readFileSync(path.join(home, "gateway.log"), "utf8")).not.toContain(token);

    output = "";
    expect(await runCli(["console", "--home", home, "--json"], { openBrowser }), output).toBe(0);
    expect(JSON.parse(output)).toMatchObject({
      url: `http://127.0.0.1:${port}/`,
      gatewayStarted: false,
      pid: payload.pid,
    });

    output = "";
    const other = await freePort();
    expect(
      await runCli(["console", "--home", home, "--port", String(other)], { openBrowser })
    ).toBe(1);
    expect(output).toContain(`already running on port ${port}, not ${other}`);
    expect(openBrowser).toHaveBeenCalledTimes(2);
  });

  it("prints the URL and token path, never the token, with --no-open", async () => {
    useConsoleBuild();
    const { home, token } = await initHome();
    const port = await startGateway(token);
    const openBrowser = opener();
    const args = ["console", "--home", home, "--port", String(port), "--no-open"];

    expect(await runCli(args, { openBrowser })).toBe(0);
    expect(output).toContain(`Operator Console: http://127.0.0.1:${port}/\n`);
    expect(output).toContain(path.join(home, "gateway.token"));
    expect(output).not.toContain("#token");

    expect(await runCli([...args, "--json"], { openBrowser })).toBe(0);
    expect(output).toContain('"opened": false');
    expect(output).not.toContain(token);
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("falls back to instructions when no browser opens", async () => {
    useConsoleBuild();
    const { home, token } = await initHome();
    const port = await startGateway(token);
    const failing = vi.fn(async (url: string): Promise<boolean> => {
      throw new Error(`cannot open ${url}`);
    });
    for (const openBrowser of [opener(false), failing]) {
      output = "";
      expect(
        await runCli(["console", "--home", home, "--port", String(port)], { openBrowser })
      ).toBe(0);
      expect(output).toContain("No browser could be opened");
      expect(output).toContain(`http://127.0.0.1:${port}/\n`);
      expect(output).not.toContain(token);
    }
  });

  it("tells an uninitialized user to run vanta init", async () => {
    const home = path.join(tempDir(), "home");
    const openBrowser = opener();
    expect(await runCli(["console", "--home", home], { openBrowser })).toBe(1);
    expect(output).toContain("not initialized");
    expect(output).toContain("vanta init");
    output = "";
    expect(await runCli(["console", "--home", home, "--json"], { openBrowser })).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ ok: false });
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("never sends the token to a program that is not a gateway", async () => {
    useConsoleBuild();
    const { home } = await initHome();
    const requests: http.IncomingMessage[] = [];
    const server = http.createServer((req, res) => {
      requests.push(req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true,"status":"live"}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.close());
    const { port } = server.address() as net.AddressInfo;
    const openBrowser = opener();

    expect(
      await runCli(["console", "--home", home, "--port", String(port)], { openBrowser })
    ).toBe(1);
    expect(output).toContain("not a Vanta Prime gateway");
    expect(output).toContain("--port");
    expect(openBrowser).not.toHaveBeenCalled();
    expect(requests.map((req) => req.url)).toEqual(["/health"]);
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });

  it("explains a mismatched token and a console that is not built", async () => {
    const { home, token } = await initHome();
    const openBrowser = opener();
    useConsoleBuild();
    const other = await startGateway("some-other-home-token-0123456789");
    expect(
      await runCli(["console", "--home", home, "--port", String(other)], { openBrowser })
    ).toBe(1);
    expect(output).toContain("does not accept the token");

    output = "";
    useConsoleBuild(false);
    const unbuilt = await startGateway(token);
    expect(
      await runCli(["console", "--home", home, "--port", String(unbuilt)], { openBrowser })
    ).toBe(1);
    expect(output).toContain("pnpm --filter @vanta-prime/ui build");
    expect(output).not.toContain(token);
    // Without the page's own script, the token would stay in the address bar.
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("reports a gateway that cannot start without waiting for the timeout", async () => {
    useConsoleBuild();
    const { home, token } = await initHome();
    // Accepts connections but never speaks HTTP, so the port is simply taken.
    const blocker = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => blocker.close());
    const { port } = blocker.address() as net.AddressInfo;
    expect(
      await runCli(["console", "--home", home, "--port", String(port)], { openBrowser: opener() })
    ).toBe(1);
    expect(output).toContain("The gateway did not start");
    expect(output).toContain("EADDRINUSE");
    expect(output).toContain("vanta doctor");
    expect(output).not.toContain(token);
  });

  it("documents the command", async () => {
    expect(await runCli(["--help"])).toBe(0);
    expect(output).toMatch(/^ {2}console /m);
    expect(output).toContain("--no-open");
  });
});

describe("console helpers", () => {
  it("chooses the opener for each platform", () => {
    const url = "http://127.0.0.1:18789/";
    expect(browserCommand(url, "linux")).toEqual({ command: "xdg-open", args: [url] });
    expect(browserCommand(url, "darwin")).toEqual({ command: "open", args: [url] });
    expect(browserCommand(url, "win32")).toEqual({
      command: "cmd",
      args: ["/c", "start", "", url],
    });
  });

  it("opens wildcard and IPv6 binds on an address a browser can use", () => {
    expect(gatewayOrigin("0.0.0.0", 18789)).toBe("http://127.0.0.1:18789");
    expect(gatewayOrigin("::", 18789)).toBe("http://[::1]:18789");
    expect(gatewayOrigin("::1", 18789)).toBe("http://[::1]:18789");
  });

  it("recognizes only a gateway's own health answer", () => {
    expect(isVantaHealth({ ok: true, status: "ok", lockdown: {}, integrity: {} })).toBe(true);
    expect(isVantaHealth({ ok: true, status: "live" })).toBe(false);
    expect(isVantaHealth(null)).toBe(false);
  });
});
