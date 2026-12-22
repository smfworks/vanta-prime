import { scrubSecrets } from "@vanta-prime/policy";
import {
  MAX_ATTRIBUTE_DEPTH,
  MAX_ATTRIBUTE_JSON_BYTES,
  MAX_ATTRIBUTE_KEYS,
  MAX_ATTRIBUTE_STRING,
} from "./schema.js";

const SECRET_WORDS = new Set([
  "secret",
  "token",
  "password",
  "passwd",
  "pwd",
  "authorization",
  "auth",
  "session",
  "signature",
  "dsn",
  "key",
  "credential",
  "cookie",
  "bearer",
  "private",
  "jwt",
  "passphrase",
  "apikey",
  "privatekey",
  "secretkey",
]);
const HIGH_SENSITIVITY_WORDS = new Set([
  "secret",
  "password",
  "passwd",
  "pwd",
  "credential",
  "cookie",
  "bearer",
  "private",
  "dsn",
  "signature",
  "jwt",
  "passphrase",
  "apikey",
  "privatekey",
  "secretkey",
]);
const SECRET_SUBSTRINGS = [
  "secretkey",
  "privatekey",
  "apikey",
  "passphrase",
  "password",
  "passwd",
  "credential",
  "signature",
  "session",
  "secret",
  "token",
  "cookie",
  "bearer",
  "auth",
  "jwt",
  "pwd",
  "dsn",
  "key",
];
const BENIGN_SUFFIXES = new Set(["id", "ids", "count", "length", "type"]);
const PLURAL_TOKENS: Record<string, string> = {
  credentials: "credential",
  cookies: "cookie",
  secrets: "secret",
  tokens: "token",
  keys: "key",
  passwords: "password",
};

function splitKeyTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => PLURAL_TOKENS[token.toLowerCase()] ?? token.toLowerCase());
}

function compactKey(key: string): string {
  return key.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function containsSecretSubstring(value: string): boolean {
  return SECRET_SUBSTRINGS.some((word) => value.includes(word));
}

function hasHighSensitivity(tokens: readonly string[], compact: string): boolean {
  if (tokens.some((token) => HIGH_SENSITIVITY_WORDS.has(token))) return true;
  return [...HIGH_SENSITIVITY_WORDS].some((word) => compact.includes(word));
}

function hasBenignSuffix(tokens: readonly string[], compact: string): boolean {
  const last = tokens[tokens.length - 1];
  if (last && BENIGN_SUFFIXES.has(last)) return true;
  return ["ids", "count", "length", "type", "id"].some((suffix) => compact.endsWith(suffix));
}

function isSecretKey(key: string): boolean {
  const tokens = splitKeyTokens(key);
  if (tokens.length === 0) return false;
  const compact = compactKey(key);
  if (hasBenignSuffix(tokens, compact) && !hasHighSensitivity(tokens, compact)) {
    return false;
  }
  if (tokens.some((token) => SECRET_WORDS.has(token) || containsSecretSubstring(token))) {
    return true;
  }
  return containsSecretSubstring(compact);
}
const BINARY_KEY = /(bytes|binary|buffer|image|base64|data[_-]?uri|blob)/i;
const DATA_URI = /^data:[a-z0-9.+/-]+;base64,/i;

function isBinaryValue(value: unknown): boolean {
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return true;
  if (value instanceof ArrayBuffer) return true;
  if (ArrayBuffer.isView(value)) return true;
  return false;
}

function clipString(value: string): string {
  const scrubbed = scrubSecrets(value);
  if (scrubbed.length <= MAX_ATTRIBUTE_STRING) return scrubbed;
  return `${scrubbed.slice(0, MAX_ATTRIBUTE_STRING)}…`;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    if (DATA_URI.test(value) || value.length > MAX_ATTRIBUTE_STRING * 4) {
      return "[omitted]";
    }
    return clipString(value);
  }
  if (isBinaryValue(value)) return "[omitted-binary]";
  if (depth >= MAX_ATTRIBUTE_DEPTH) return "[truncated]";
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ATTRIBUTE_KEYS).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = Object.create(null) as Record<string, unknown>;
    const entries = Object.entries(value as Record<string, unknown>).slice(
      0,
      MAX_ATTRIBUTE_KEYS
    );
    for (const [key, nested] of entries) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      if (isSecretKey(key) || BINARY_KEY.test(key)) {
        out[key] = "[redacted]";
        continue;
      }
      out[key] = sanitizeValue(nested, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function sanitizeAttributes(input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  const sanitized = sanitizeValue(input, 0);
  const record =
    sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
      ? (sanitized as Record<string, unknown>)
      : { value: sanitized };
  const encoded = JSON.stringify(record);
  if (encoded.length <= MAX_ATTRIBUTE_JSON_BYTES) return record;
  return {
    truncated: true,
    bytes: encoded.length,
  };
}
