import crypto from "node:crypto";

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) return direct[0];
  if (typeof direct === "string") return direct;
  const found = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase()
  );
  if (!found) return undefined;
  return Array.isArray(found[1]) ? found[1][0] : found[1];
}

export function hmacSha256Hex(secret: string, payload: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

export function signOutboundBody(secret: string, body: string): string {
  return `sha256=${hmacSha256Hex(secret, body)}`;
}

function normalizeSignature(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("sha256=")) return trimmed.slice("sha256=".length);
  if (trimmed.startsWith("v0=")) return trimmed.slice("v0=".length);
  return trimmed;
}

function timingSafeEqualHex(left: string, right: string): boolean {
  try {
    const a = Buffer.from(left, "hex");
    const b = Buffer.from(right, "hex");
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function verifyInboundSignature(input: {
  secret: string;
  rawBody: string;
  headers?: Record<string, string | string[] | undefined>;
  adapter: "webhook" | "slack" | "discord";
}): boolean {
  const headers = input.headers;
  const signature =
    headerValue(headers, "x-vanta-signature") ??
    headerValue(headers, "x-hub-signature-256") ??
    headerValue(headers, "x-slack-signature") ??
    headerValue(headers, "x-signature-sha256");
  if (!signature) return false;

  if (input.adapter === "slack") {
    const timestamp = headerValue(headers, "x-slack-request-timestamp");
    if (timestamp) {
      const base = `v0:${timestamp}:${input.rawBody}`;
      return timingSafeEqualHex(
        normalizeSignature(signature),
        hmacSha256Hex(input.secret, base)
      );
    }
  }

  return timingSafeEqualHex(
    normalizeSignature(signature),
    hmacSha256Hex(input.secret, input.rawBody)
  );
}

export function readHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string | undefined {
  return headerValue(headers, name);
}
