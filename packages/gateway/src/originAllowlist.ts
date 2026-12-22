export interface OriginDecision {
  allowed: boolean;
  origin?: string;
  reason?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function parseAllowedOrigins(
  configured: readonly string[] | undefined,
  envValue = process.env.VANTA_ALLOWED_ORIGINS
): string[] {
  const fromOption = configured ?? [];
  const fromEnv = (envValue ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const seen = new Set<string>();
  const origins: string[] = [];
  for (const raw of [...fromOption, ...fromEnv]) {
    const normalized = normalizeOrigin(raw);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    origins.push(normalized);
  }
  return origins;
}

export function readOriginHeader(
  headers: { origin?: string | string[] } | undefined
): string | undefined {
  const raw = headers?.origin;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!url.hostname) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Wildcard binds have no origin of their own. */
export function isWildcardHost(host: string): boolean {
  return host === "" || host === "0.0.0.0" || host === "::";
}

export function isLoopbackOrigin(origin: string): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  try {
    const url = new URL(normalized);
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Browser callers send Origin and must match loopback or the configured
 * allowlist. Non-browser CLI/ACP clients omit Origin and remain allowed,
 * subject to token or ticket authentication.
 */
export function evaluateOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[]
): OriginDecision {
  if (origin === undefined) {
    return { allowed: true };
  }
  const normalized = normalizeOrigin(origin);
  if (!normalized) {
    return {
      allowed: false,
      origin,
      reason: "Origin header is malformed.",
    };
  }
  if (isLoopbackOrigin(normalized)) {
    return { allowed: true, origin: normalized };
  }
  if (allowedOrigins.includes(normalized)) {
    return { allowed: true, origin: normalized };
  }
  return {
    allowed: false,
    origin: normalized,
    reason: `Origin '${normalized}' is not allowed.`,
  };
}

export function corsHeadersForOrigin(
  origin: string | undefined,
  allowedOrigins: readonly string[]
): Record<string, string> {
  const decision = evaluateOrigin(origin, allowedOrigins);
  if (!origin || !decision.allowed || !decision.origin) {
    return { vary: "Origin" };
  }
  return {
    vary: "Origin",
    "access-control-allow-origin": decision.origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type, X-Vanta-Ticket",
    "access-control-max-age": "600",
  };
}
