const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class CanonicalJsonError extends Error {
  readonly code = "INDEX_PAYLOAD_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "CanonicalJsonError";
  }
}

/**
 * Deterministic JSON serialization with sorted object keys so identical
 * index payloads always produce the same Ed25519 signing bytes.
 * Prototype keys are rejected (not stripped) before signing or verifying.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function assertCanonicalPrototypeKeys(value: unknown, pathLabel = "$"): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertCanonicalPrototypeKeys(item, `${pathLabel}[${index}]`)
    );
    return;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (BLOCKED_KEYS.has(key)) {
      throw new CanonicalJsonError(
        `INDEX_PAYLOAD_INVALID: reject, don't strip prototype key '${key}' at ${pathLabel}.`
      );
    }
    assertCanonicalPrototypeKeys(
      (value as Record<string, unknown>)[key],
      `${pathLabel}.${key}`
    );
  }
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
    if (BLOCKED_KEYS.has(key)) {
      throw new CanonicalJsonError(
        `INDEX_PAYLOAD_INVALID: reject, don't strip prototype key '${key}'.`
      );
    }
    const nested = input[key];
    if (nested === undefined) continue;
    out[key] = canonicalize(nested);
  }
  return out;
}
