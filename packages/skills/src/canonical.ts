/**
 * Deterministic JSON serialization with sorted object keys so identical
 * index payloads always produce the same Ed25519 signing bytes.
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
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(input).sort()) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    const nested = input[key];
    if (nested === undefined) continue;
    out[key] = canonicalize(nested);
  }
  return out;
}
