import {
  assertSafeOutboundTarget,
  OutboundNetworkError,
  type DnsLookup,
} from "@vanta-prime/policy";

export const WEB_FETCH_TIMEOUT_MS = 15_000;
export const WEB_FETCH_MAX_REDIRECTS = 5;
export const WEB_FETCH_MAX_BYTES = 64 * 1024;
export const WEB_FETCH_MAX_OUTPUT_CHARS = 100_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface WebFetchSeams {
  fetch?: typeof fetch;
  lookup?: DnsLookup;
  /** Test-only override. Production default is false. */
  allowPrivateNetwork?: boolean;
  maxRedirects?: number;
  maxBytes?: number;
  timeoutMs?: number;
  maxOutputChars?: number;
}

export interface WebFetchOptions extends WebFetchSeams {
  getAllowlist?: () => readonly string[];
  /** Caller abort signal; combined with the fetch timeout. */
  signal?: AbortSignal;
}

function combineAbortSignals(
  signals: Array<AbortSignal | undefined>
): { signal: AbortSignal; cleanup: () => void } {
  const present = signals.filter((s): s is AbortSignal => Boolean(s));
  if (present.length === 1) {
    return { signal: present[0], cleanup: () => undefined };
  }
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any(present), cleanup: () => undefined };
  }
  const controller = new AbortController();
  const onAbort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  for (const signal of present) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      for (const signal of present) {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}

interface CappedBody {
  text: string;
  truncated: boolean;
}

function capOutput(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n… output truncated`;
}

async function discardBody(response: Response): Promise<void> {
  try {
    if (response.body) {
      await response.body.cancel();
      return;
    }
  } catch {
    // fall through to buffered drain
  }
  try {
    if (typeof response.arrayBuffer === "function") {
      await response.arrayBuffer();
      return;
    }
    if (typeof response.text === "function") {
      await response.text();
    }
  } catch {
    // unread redirect bodies are discarded best-effort
  }
}

async function readCappedBody(
  response: Response,
  maxBytes: number
): Promise<CappedBody> {
  const reader = response.body?.getReader?.();
  if (reader) {
    const decoder = new TextDecoder("utf-8");
    let received = 0;
    let text = "";
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const remaining = maxBytes - received;
        if (value.byteLength > remaining) {
          text += decoder.decode(value.subarray(0, remaining), { stream: true });
          received = maxBytes;
          truncated = true;
          await reader.cancel();
          break;
        }
        received += value.byteLength;
        text += decoder.decode(value, { stream: true });
        if (received >= maxBytes) {
          truncated = true;
          await reader.cancel();
          break;
        }
      }
    } finally {
      text += decoder.decode();
    }
    return { text, truncated };
  }

  if (typeof response.arrayBuffer === "function") {
    const buffer = new Uint8Array(await response.arrayBuffer());
    const truncated = buffer.byteLength > maxBytes;
    const slice = truncated ? buffer.subarray(0, maxBytes) : buffer;
    return { text: new TextDecoder("utf-8").decode(slice), truncated };
  }

  if (typeof response.text === "function") {
    const raw = await response.text();
    const encoded = new TextEncoder().encode(raw);
    const truncated = encoded.byteLength > maxBytes;
    const slice = truncated ? encoded.subarray(0, maxBytes) : encoded;
    return { text: new TextDecoder("utf-8").decode(slice), truncated };
  }

  return { text: "", truncated: false };
}

function redirectTarget(current: URL, location: string | null): URL {
  if (!location || location.trim().length === 0) {
    throw new OutboundNetworkError(
      "REDIRECT_LOCATION_INVALID",
      "Redirect response is missing a Location header."
    );
  }
  try {
    return new URL(location, current);
  } catch {
    throw new OutboundNetworkError(
      "REDIRECT_LOCATION_INVALID",
      "Redirect Location header is not a valid URL."
    );
  }
}

export async function executeWebFetch(
  rawUrl: string,
  options: WebFetchOptions = {}
): Promise<string> {
  const fetchImpl = options.fetch ?? fetch;
  const maxRedirects = options.maxRedirects ?? WEB_FETCH_MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? WEB_FETCH_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? WEB_FETCH_TIMEOUT_MS;
  const maxOutputChars = options.maxOutputChars ?? WEB_FETCH_MAX_OUTPUT_CHARS;
  const allowlist = options.getAllowlist?.() ?? [];
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;

  if (options.signal?.aborted) {
    const err = new Error("This operation was aborted");
    err.name = "AbortError";
    throw err;
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const combined = combineAbortSignals([timeoutController.signal, options.signal]);
  try {
    let current = await assertSafeOutboundTarget(rawUrl, {
      allowlist,
      allowPrivateNetwork,
      lookup: options.lookup,
    });

    for (let hop = 0; ; hop++) {
      if (combined.signal.aborted) {
        const err = new Error("This operation was aborted");
        err.name = "AbortError";
        throw err;
      }
      const response = await fetchImpl(current, {
        signal: combined.signal,
        redirect: "manual",
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        await discardBody(response);
        if (hop >= maxRedirects) {
          throw new OutboundNetworkError(
            "REDIRECT_LIMIT_EXCEEDED",
            `Redirect limit exceeded (max ${maxRedirects}).`
          );
        }
        const next = redirectTarget(current, response.headers.get("location"));
        current = await assertSafeOutboundTarget(next.toString(), {
          allowlist,
          allowPrivateNetwork,
          lookup: options.lookup,
        });
        continue;
      }

      const { text, truncated } = await readCappedBody(response, maxBytes);
      const body = capOutput(text, maxOutputChars);
      return JSON.stringify({
        status: response.status,
        contentType: response.headers.get("content-type"),
        body,
        truncated: truncated || text.length > maxOutputChars,
      });
    }
  } finally {
    clearTimeout(timer);
    combined.cleanup();
  }
}
