export const PROVIDER_POLICY_DENIED = "PROVIDER_POLICY_DENIED";
export const PROVIDER_INTEGRITY_LOCKDOWN = "INTEGRITY_LOCKDOWN";
export const PROVIDER_UNDECLARED_HOST = "UNDECLARED_OUTBOUND_HOST";
export const PROVIDER_ROLE_UNAVAILABLE = "PROVIDER_ROLE_UNAVAILABLE";
export const PROVIDER_FALLBACK_EXHAUSTED = "PROVIDER_FALLBACK_EXHAUSTED";
export const PROVIDER_IMAGE_INVALID = "PROVIDER_IMAGE_INVALID";
export const PROVIDER_VISION_UNAVAILABLE = "PROVIDER_VISION_UNAVAILABLE";

export class ProviderRegistryError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly fatal: boolean;

  constructor(
    code: string,
    message: string,
    options: { retryable?: boolean; fatal?: boolean } = {}
  ) {
    super(message);
    this.name = "ProviderRegistryError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.fatal = options.fatal ?? !this.retryable;
  }
}

export function isProviderRegistryError(
  err: unknown
): err is ProviderRegistryError {
  return err instanceof ProviderRegistryError;
}

export function isFatalProviderFailure(err: unknown): boolean {
  if (isProviderRegistryError(err)) return err.fatal;
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const message = err instanceof Error ? err.message : String(err);
  if (
    code === PROVIDER_POLICY_DENIED ||
    code === PROVIDER_INTEGRITY_LOCKDOWN ||
    code === PROVIDER_UNDECLARED_HOST ||
    message.includes(PROVIDER_INTEGRITY_LOCKDOWN) ||
    message.includes(PROVIDER_UNDECLARED_HOST) ||
    message.includes("POLICY_DENIED")
  ) {
    return true;
  }
  return false;
}

export function isTransientProviderFailure(
  err: unknown,
  status?: number
): boolean {
  if (isFatalProviderFailure(err)) return false;
  if (typeof status === "number") {
    if (status === 429 || status >= 500) return true;
    if (status >= 400) return false;
  }
  const message = err instanceof Error ? err.message : String(err ?? "");
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const haystack = `${code} ${message}`.toLowerCase();
  return (
    haystack.includes("timeout") ||
    haystack.includes("timed out") ||
    haystack.includes("econnrefused") ||
    haystack.includes("econnreset") ||
    haystack.includes("enotfound") ||
    haystack.includes("eai_again") ||
    haystack.includes("fetch failed") ||
    haystack.includes("network") ||
    haystack.includes("unavailable") ||
    haystack.includes("rate limit") ||
    haystack.includes("429") ||
    /\b5\d\d\b/.test(haystack)
  );
}

export function redactProviderSecret(
  text: string,
  secret: string | undefined
): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join("[REDACTED]");
}
