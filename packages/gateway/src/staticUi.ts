import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/**
 * `ws:`/`wss:` and the loopback hosts keep manual connections to another local
 * gateway working. `[::1]` is absent because CSP has no IPv6 host syntax; a
 * console served from `[::1]` is covered by 'self'.
 */
export const UI_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: http://127.0.0.1:* http://localhost:*",
  "frame-src 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Host page for plugin panels. It must match packages/ui/public. */
export const PLUGIN_FRAME_PATH = "/plugin-frame.html";

/**
 * A srcdoc frame would inherit the console policy, which blocks the inline
 * scripts plugin panels are made of. The frame page therefore carries its own
 * policy: an opaque origin where inline code runs but nothing can be fetched.
 */
export const PLUGIN_FRAME_CONTENT_SECURITY_POLICY = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join("; ");

/** Tells the console that its own origin is the gateway. */
const SERVED_BY_GATEWAY_META = '<meta name="vanta-served-by" content="gateway" />';

const MISSING_BUNDLE_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Operator Console not built · Vanta Prime</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #05070c; color: #e8edf7; font: 16px/1.6 system-ui, sans-serif; }
      main { max-width: 34rem; padding: 2rem; }
      h1 { font-size: 1.4rem; }
      code { padding: .15rem .4rem; border-radius: .3rem; background: #141a26; font-size: .9em; }
    </style>
  </head>
  <body>
    <main>
      <h1>The Operator Console is not built yet</h1>
      <p>The gateway is running, but it could not find the console files. Build them from the repository root:</p>
      <p><code>pnpm build</code></p>
      <p>To build only the console, run <code>pnpm --filter @vanta-prime/ui build</code>.</p>
      <p>Then reload this page. The gateway does not need a restart.</p>
    </main>
  </body>
</html>
`;

/** An explicit option wins over VANTA_UI_DIST_DIR, then the workspace build output. */
export function resolveUiDistDir(
  explicit?: string,
  envValue = process.env.VANTA_UI_DIST_DIR
): string {
  const configured = explicit?.trim() || envValue?.trim();
  if (configured) return path.resolve(configured);
  // Both src/ and dist/ sit directly inside the gateway package.
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ui/dist");
}

type PathResult = { ok: true; segments: string[] } | { ok: false };

/**
 * Decodes one request path into plain file-name segments. Works on the raw
 * request target, because URL parsing would silently normalize `..` away.
 */
export function parseAssetPath(rawPath: string): PathResult {
  let decoded: string;
  try {
    // An encoded separator never appears in a genuine asset name.
    if (/%(?:2f|5c|00)/i.test(rawPath)) return { ok: false };
    decoded = decodeURIComponent(rawPath);
  } catch {
    return { ok: false };
  }
  if (!decoded.startsWith("/") || /[\\\0]/.test(decoded)) return { ok: false };
  // A leftover escape means double encoding, such as %252e%252e.
  if (/%[0-9a-f]{2}/i.test(decoded)) return { ok: false };
  const segments = decoded.slice(1).split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) return { ok: false };
  return { ok: true, segments };
}

/** Returns the real path of a regular file inside the root, or null. */
function resolveInside(root: string, segments: string[]): string | null {
  if (segments.some((segment) => segment === "" || segment.startsWith("."))) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(path.join(realRoot, ...segments));
    if (!real.startsWith(realRoot + path.sep)) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function send(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  contentType: string,
  cacheControl: string,
  body: Buffer | string
): void {
  const pluginFrame = status === 200 && req.url?.split("?")[0] === PLUGIN_FRAME_PATH;
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": cacheControl,
    "content-security-policy": pluginFrame
      ? PLUGIN_FRAME_CONTENT_SECURITY_POLICY
      : UI_CONTENT_SECURITY_POLICY,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": pluginFrame ? "SAMEORIGIN" : "DENY",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendText(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  text: string
): void {
  send(req, res, status, "text/plain; charset=utf-8", "no-store", text);
}

/**
 * Serves the built Operator Console. Call it only after every gateway route
 * has declined the request. Returns false when the request is not a page or
 * asset request, so the caller keeps its own answer for it.
 *
 * The console uses hash routes, so unknown paths are a 404 and never fall back
 * to index.html. Files are read per request, so a rebuild needs no restart.
 */
export function serveStaticUi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  distDir: string
): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;

  const parsed = parseAssetPath((req.url ?? "/").split("?")[0]!);
  if (!parsed.ok) {
    sendText(req, res, 400, "Bad request");
    return true;
  }
  const [first, ...rest] = parsed.segments;
  const isIndex = rest.length === 0 && (first === "" || first === "index.html");
  const filePath = resolveInside(distDir, isIndex ? ["index.html"] : parsed.segments);

  if (!filePath) {
    if (!isIndex) return false;
    send(req, res, 503, MIME_TYPES[".html"]!, "no-store", MISSING_BUNDLE_PAGE);
    return true;
  }

  let body: Buffer | string;
  try {
    body = fs.readFileSync(filePath);
  } catch {
    sendText(req, res, 500, "The console file could not be read.");
    return true;
  }
  if (isIndex) {
    body = body.toString("utf8").replace(/<head[^>]*>/i, (tag) => tag + SERVED_BY_GATEWAY_META);
  }
  // Vite puts a content hash in every name under assets/.
  const hashed = first === "assets" && /-[\w-]{8,}\.\w+(?:\.map)?$/.test(filePath);
  send(
    req,
    res,
    200,
    MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    hashed ? "public, max-age=31536000, immutable" : isIndex ? "no-store" : "no-cache",
    body
  );
  return true;
}
