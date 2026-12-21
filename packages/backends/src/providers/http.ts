import type { ProviderRole } from "@vanta-prime/policy";
import { ProviderRegistryError, redactProviderSecret } from "./errors.js";
import type { ProviderRegistry } from "./registry.js";
import type { FallbackReceipt, RegisteredProvider } from "./types.js";

export interface ProviderHttpRequest {
  role: ProviderRole;
  path: string;
  body?: unknown;
  timeoutMs?: number;
}

export class ProviderHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ProviderHttpError";
    this.status = status;
  }
}

export async function invokeProviderHttp(
  registry: ProviderRegistry,
  provider: RegisteredProvider,
  secret: string | undefined,
  request: ProviderHttpRequest,
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  if (provider.kind === "mock") {
    return { ok: true, providerId: provider.id, role: request.role };
  }
  const base = provider.baseUrl.replace(/\/+$/, "");
  const url = `${base}${request.path.startsWith("/") ? request.path : `/${request.path}`}`;
  registry.assertDeclaredHost(provider, url);
  const timeoutMs = request.timeoutMs ?? provider.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (secret) {
      if (provider.kind === "anthropic-compatible") {
        headers["x-api-key"] = secret;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers.Authorization = `Bearer ${secret}`;
      }
    }
    const res = await fetchImpl(url, {
      method: request.body === undefined ? "GET" : "POST",
      headers,
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = redactProviderSecret(
        (await res.text().catch(() => "")).slice(0, 300),
        secret
      );
      throw new ProviderHttpError(
        res.status,
        `Provider '${provider.id}' HTTP ${res.status}${detail ? `: ${detail}` : ""}`
      );
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      return await res.json();
    }
    return await res.text();
  } catch (err: unknown) {
    if (err instanceof ProviderHttpError || err instanceof ProviderRegistryError) {
      throw err;
    }
    const message = redactProviderSecret(
      err instanceof Error ? err.message : "Provider request failed.",
      secret
    );
    throw new Error(message);
  } finally {
    clearTimeout(timer);
  }
}

export function pathForRole(role: ProviderRole, kind: string): string {
  switch (role) {
    case "chat":
    case "vision":
      return kind === "anthropic-compatible" ? "/messages" : "/chat/completions";
    case "embeddings":
      return "/embeddings";
    case "media":
      return "/images/generations";
    default: {
      const exhaustive: never = role;
      return exhaustive;
    }
  }
}

export async function invokeRoleHttp(
  registry: ProviderRegistry,
  role: ProviderRole,
  body: unknown,
  options: {
    fetch?: typeof fetch;
    lockdown?: boolean;
    audit?: ConstructorParameters<typeof Object>[0] extends never ? never : import("@vanta-prime/policy").AuditLog;
    sessionId?: string;
    agentId?: string;
  } = {}
): Promise<{ value: unknown; receipt: FallbackReceipt }> {
  return registry.invokeRole(
    role,
    (provider, secret) =>
      invokeProviderHttp(
        registry,
        provider,
        secret,
        { role, path: pathForRole(role, provider.kind), body },
        options.fetch ?? fetch
      ),
    {
      lockdown: options.lockdown,
      audit: options.audit,
      sessionId: options.sessionId,
      agentId: options.agentId,
    }
  );
}
