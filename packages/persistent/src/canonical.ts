import crypto from "node:crypto";

/**
 * Deterministic JSON serialization with sorted object keys so identical
 * values always produce the same SHA-256 digest. Matches Proposal.argsSha256.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      return null;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const nested = input[key];
    if (nested === undefined) continue;
    out[key] = canonicalize(nested);
  }
  return out;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function sha256Canonical(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export function newRunId(): string {
  return `pr_${crypto.randomBytes(6).toString("hex")}`;
}
