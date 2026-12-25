import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createGateway, type GatewayHandle, type GatewayOptions } from "../server.js";
import {
  PLUGIN_FRAME_PATH,
  UI_CONTENT_SECURITY_POLICY,
  parseAssetPath,
  resolveUiDistDir,
} from "../staticUi.js";

const TOKEN = "static-ui-gateway-token-0123456789";
const SECRET = "outside the console directory";
const dirs: string[] = [];
const gateways: GatewayHandle[] = [];

function tempDir(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vp-static-${name}-`));
  dirs.push(dir);
  return dir;
}

/** A console build plus a secret file right next to it. */
function makeDist(): string {
  const root = tempDir("dist");
  const dist = path.join(root, "dist");
  fs.mkdirSync(path.join(dist, "assets"), { recursive: true });
  fs.writeFileSync(path.join(root, "secret.txt"), SECRET);
  fs.writeFileSync(
    path.join(dist, "index.html"),
    '<!doctype html><html><head><title>Console</title></head><body><div id="root"></div></body></html>'
  );
  fs.writeFileSync(path.join(dist, "plugin-frame.html"), "<!doctype html><title>Frame</title>");
  fs.writeFileSync(path.join(dist, ".env"), SECRET);
  for (const name of [
    "index-Ab12_Cd3.js",
    "index-Ab12_Cd3.js.map",
    "index-Ab12_Cd3.css",
    "chunk-Ab12_Cd3.mjs",
    "font-Ab12_Cd3.woff2",
    "logo.svg",
    "logo.png",
    "favicon.ico",
    "data.json",
    "file.unknown",
  ]) {
    fs.writeFileSync(path.join(dist, "assets", name), `content of ${name}`);
  }
  return dist;
}

async function start(options: Partial<GatewayOptions> = {}): Promise<GatewayHandle> {
  const gateway = await createGateway({
    workspaceRoot: tempDir("workspace"),
    token: TOKEN,
    port: 0,
    integrityCheckIntervalMs: 0,
    skillWatch: false,
    ...options,
  });
  gateways.push(gateway);
  return gateway;
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** fetch() normalizes dot segments, so traversal must be sent as a raw target. */
function raw(port: number, target: string, method = "GET"): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: target, method }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function directive(policy: unknown, name: string): string | undefined {
  return String(policy)
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `));
}

afterEach(async () => {
  for (const gateway of gateways.splice(0)) await gateway.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("gateway-served Operator Console", () => {
  it("serves index.html with security headers and marks its own origin", async () => {
    const { port } = await start({ uiDistDir: makeDist() });
    for (const target of ["/", "/index.html", "/?theme=dark"]) {
      const res = await raw(port, target);
      expect(res.status, target).toBe(200);
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["content-security-policy"]).toBe(UI_CONTENT_SECURITY_POLICY);
      expect(res.body).toContain('<meta name="vanta-served-by" content="gateway" />');
      expect(res.body).toContain('<div id="root">');
      expect(res.body).not.toContain(TOKEN);
    }
  });

  it("uses a restrictive content security policy", () => {
    const policy = UI_CONTENT_SECURITY_POLICY;
    expect(directive(policy, "default-src")).toBe("default-src 'self'");
    expect(directive(policy, "script-src")).toBe("script-src 'self'");
    expect(directive(policy, "object-src")).toBe("object-src 'none'");
    expect(directive(policy, "base-uri")).toBe("base-uri 'self'");
    expect(directive(policy, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("serves assets with the right type and caches only hashed names for good", async () => {
    const { port } = await start({ uiDistDir: makeDist() });
    const types: Record<string, string> = {
      "index-Ab12_Cd3.js": "text/javascript; charset=utf-8",
      "chunk-Ab12_Cd3.mjs": "text/javascript; charset=utf-8",
      "index-Ab12_Cd3.css": "text/css; charset=utf-8",
      "index-Ab12_Cd3.js.map": "application/json; charset=utf-8",
      "font-Ab12_Cd3.woff2": "font/woff2",
      "logo.svg": "image/svg+xml",
      "logo.png": "image/png",
      "favicon.ico": "image/x-icon",
      "data.json": "application/json; charset=utf-8",
      "file.unknown": "application/octet-stream",
    };
    for (const [name, type] of Object.entries(types)) {
      const res = await raw(port, `/assets/${name}`);
      expect(res.status, name).toBe(200);
      expect(res.headers["content-type"], name).toBe(type);
      expect(res.headers["x-content-type-options"], name).toBe("nosniff");
      expect(res.headers["cache-control"], name).toBe(
        name.includes("Ab12_Cd3") ? "public, max-age=31536000, immutable" : "no-cache"
      );
      expect(res.body).toBe(`content of ${name}`);
    }
  });

  it("answers HEAD without a body and leaves other methods to the gateway", async () => {
    const { port } = await start({ uiDistDir: makeDist() });
    const get = await raw(port, "/");
    const head = await raw(port, "/", "HEAD");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(get.body)));
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      const res = await raw(port, "/index.html", method);
      expect(res.status, method).toBe(404);
      expect(res.body, method).toBe("Not found");
    }
  });

  it("rejects traversal in every encoding", async () => {
    const { port } = await start({ uiDistDir: makeDist() });
    for (const target of [
      "/../secret.txt",
      "/assets/../../secret.txt",
      "/%2e%2e/secret.txt",
      "/%2E%2E/secret.txt",
      "/.%2e/secret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e%2fsecret.txt",
      "/..%5csecret.txt",
      "/..\\secret.txt",
      "/%252e%252e/secret.txt",
      "/%252e%252e%252fsecret.txt",
      "/index.html%00.js",
      "/%zz",
      "/%c0%ae%c0%ae/secret.txt",
    ]) {
      const res = await raw(port, target);
      expect(res.status, target).toBe(400);
      expect(res.body, target).not.toContain(SECRET);
      expect(res.headers["x-content-type-options"], target).toBe("nosniff");
    }
    for (const target of ["//secret.txt", "//etc/passwd", "/.env", "/assets", "/assets/", "/nope.js"]) {
      const res = await raw(port, target);
      expect(res.status, target).toBe(404);
      expect(res.body, target).not.toContain(SECRET);
    }
  });

  it("follows symlinks only while they stay inside the console directory", async () => {
    const dist = makeDist();
    const root = path.dirname(dist);
    fs.symlinkSync(path.join(root, "secret.txt"), path.join(dist, "leak.txt"));
    fs.symlinkSync(root, path.join(dist, "up"));
    fs.symlinkSync(path.join(dist, "assets", "logo.svg"), path.join(dist, "inside.svg"));
    // A sibling whose name starts with the root's name is still outside.
    fs.mkdirSync(`${dist}-other`);
    fs.writeFileSync(path.join(`${dist}-other`, "x.txt"), SECRET);
    fs.symlinkSync(path.join(`${dist}-other`, "x.txt"), path.join(dist, "sibling.txt"));

    const { port } = await start({ uiDistDir: dist });
    for (const target of ["/leak.txt", "/up/secret.txt", "/sibling.txt"]) {
      const res = await raw(port, target);
      expect(res.status, target).toBe(404);
      expect(res.body, target).not.toContain(SECRET);
    }
    expect((await raw(port, "/inside.svg")).status).toBe(200);
  });

  it("explains a missing bundle and picks up a later build without a restart", async () => {
    const dist = path.join(tempDir("missing"), "dist");
    const { port } = await start({ uiDistDir: dist });
    const missing = await raw(port, "/");
    expect(missing.status).toBe(503);
    expect(missing.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(missing.headers["cache-control"]).toBe("no-store");
    expect(missing.headers["content-security-policy"]).toBe(UI_CONTENT_SECURITY_POLICY);
    expect(missing.body).toContain("pnpm build");
    expect(missing.body).toContain("pnpm --filter @vanta-prime/ui build");
    expect((await raw(port, "/health")).status).toBe(200);
    expect((await raw(port, "/assets/app.js")).status).toBe(404);

    fs.mkdirSync(dist);
    expect((await raw(port, "/")).status).toBe(503);
    fs.writeFileSync(path.join(dist, "index.html"), "<head></head>built");
    expect((await raw(port, "/")).body).toContain("built");
  });

  it("keeps every gateway route ahead of files with the same name", async () => {
    const dist = makeDist();
    fs.writeFileSync(path.join(dist, "health"), "shadow");
    fs.mkdirSync(path.join(dist, "auth"));
    fs.writeFileSync(path.join(dist, "auth", "ticket"), "shadow");
    const { port } = await start({ uiDistDir: dist });

    const health = await raw(port, "/health");
    expect(health.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(JSON.parse(health.body)).toMatchObject({ ok: true, status: "ok" });
    expect((await raw(port, "/auth/ticket")).status).toBe(405);
    expect((await raw(port, "/auth/ticket", "POST")).status).toBe(401);
    expect((await raw(port, "/channels/unknown/inbound", "POST")).status).toBe(401);
    expect((await raw(port, "/api/anything")).body).toBe("Not found");

    const ticket = (await (
      await fetch(`http://127.0.0.1:${port}/auth/ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, Origin: `http://127.0.0.1:${port}` },
      })
    ).json()) as { ticket: string };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?ticket=${ticket.ticket}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.close();
  });

  it.skipIf(process.platform !== "linux")(
    "lets the console connect back to the address it was served from",
    async () => {
      const { port } = await start({ uiDistDir: makeDist(), host: "127.0.0.2" });
      const ticketFor = async (origin: string): Promise<number> =>
        (
          await fetch(`http://127.0.0.2:${port}/auth/ticket`, {
            method: "POST",
            headers: { Authorization: `Bearer ${TOKEN}`, Origin: origin },
          })
        ).status;
      expect(await ticketFor(`http://127.0.0.2:${port}`)).toBe(200);
      expect(await ticketFor("http://127.0.0.2:1")).toBe(403);
      expect(await ticketFor("http://console.example.com")).toBe(403);
    }
  );

  it("gives plugin panels their own frame policy", async () => {
    const { port } = await start({ uiDistDir: makeDist() });
    const frame = await raw(port, PLUGIN_FRAME_PATH);
    const policy = frame.headers["content-security-policy"];
    expect(frame.status).toBe(200);
    expect(frame.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(directive(policy, "frame-ancestors")).toBe("frame-ancestors 'self'");
    // Inline panel scripts run, in an opaque origin that cannot reach the network.
    expect(directive(policy, "sandbox")).toBe("sandbox allow-scripts");
    expect(directive(policy, "script-src")).toBe("script-src 'unsafe-inline'");
    expect(directive(policy, "default-src")).toBe("default-src 'none'");
    expect(directive(policy, "connect-src")).toBeUndefined();
    // The console itself may frame that page and nothing from elsewhere.
    expect(directive(UI_CONTENT_SECURITY_POLICY, "frame-src")).toBe("frame-src 'self'");
  });
});

describe("console directory and path parsing", () => {
  it("prefers the option, then the environment, then the workspace build", () => {
    expect(resolveUiDistDir("/opt/console", "/env/console")).toBe(path.resolve("/opt/console"));
    expect(resolveUiDistDir(undefined, "/env/console")).toBe(path.resolve("/env/console"));
    expect(resolveUiDistDir(undefined, " ")).toMatch(/packages[\\/]ui[\\/]dist$/);
  });

  it("decodes ordinary names", () => {
    expect(parseAssetPath("/assets/a%20b.js")).toEqual({ ok: true, segments: ["assets", "a b.js"] });
    expect(parseAssetPath("assets/a.js")).toEqual({ ok: false });
  });
});
