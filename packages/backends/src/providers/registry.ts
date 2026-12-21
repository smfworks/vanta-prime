import {
  PROVIDER_ROLES,
  assertDeclaredOutboundHost,
  defaultDeclaredHosts,
  defaultFallbackChains,
  listProviders,
  resolveSecretRef,
  secretStatusForRef,
  type AuditLog,
  type ProviderRole,
  type ProvidersConfig,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  PROVIDER_FALLBACK_EXHAUSTED,
  PROVIDER_INTEGRITY_LOCKDOWN,
  PROVIDER_POLICY_DENIED,
  PROVIDER_ROLE_UNAVAILABLE,
  PROVIDER_UNDECLARED_HOST,
  PROVIDER_VISION_UNAVAILABLE,
  ProviderRegistryError,
  isFatalProviderFailure,
  isTransientProviderFailure,
  redactProviderSecret,
} from "./errors.js";
import type {
  FallbackReceipt,
  ProviderHealthResult,
  ProviderInvokeResult,
  ProviderRegistryOptions,
  ProviderSkip,
  RegisteredProvider,
} from "./types.js";

export interface ProviderRegistryAudit {
  audit?: AuditLog;
  sessionId?: string;
  agentId?: string;
}

export interface InvokeRoleOptions extends ProviderRegistryAudit {
  lockdown?: boolean;
  policyDenied?: boolean;
  policyReason?: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function registeredProviderFromSettings(
  entry: ProvidersConfig["entries"][number]
): RegisteredProvider {
  return {
    id: entry.id,
    kind: entry.kind,
    roles: entry.roles ?? ["chat"],
    baseUrl: entry.baseUrl,
    declaredHosts:
      entry.declaredHosts ?? defaultDeclaredHosts(entry.kind, entry.baseUrl),
    secretRef: entry.secretRef ?? entry.apiKeyRef ?? "none",
    label: entry.label,
    model: entry.model,
    ...(entry.maxTokens !== undefined ? { maxTokens: entry.maxTokens } : {}),
    ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
  };
}

export class ProviderRegistry {
  private readonly providers = new Map<string, RegisteredProvider>();
  private readonly chains: Record<ProviderRole, string[]> = {
    chat: [],
    vision: [],
    embeddings: [],
    media: [],
  };
  private readonly options: ProviderRegistryOptions;

  constructor(options: ProviderRegistryOptions = {}) {
    this.options = options;
  }

  static fromSettings(
    settings: VantaSecuritySettings,
    options: ProviderRegistryOptions = {}
  ): ProviderRegistry {
    const registry = new ProviderRegistry({
      ...options,
      multimodal: options.multimodal ?? settings.providers.multimodal,
    });
    const listed = listProviders(settings, {
      homeDir: options.homeDir,
      env: options.env,
    });
    for (const entry of settings.providers.entries) {
      registry.register(registeredProviderFromSettings(entry));
    }
    const defaults = defaultFallbackChains(
      settings.providers.entries,
      settings.providers.activeId
    );
    for (const role of PROVIDER_ROLES) {
      registry.setFallbackChain(
        role,
        settings.providers.fallbackChains?.[role] ??
          listed.fallbackChains[role] ??
          defaults[role]
      );
    }
    return registry;
  }

  register(entry: RegisteredProvider): void {
    if (!entry.id.trim()) {
      throw new ProviderRegistryError(
        "PROVIDER_INVALID",
        "Provider id is required.",
        { fatal: true }
      );
    }
    if (!entry.roles.length) {
      throw new ProviderRegistryError(
        "PROVIDER_INVALID",
        `Provider '${entry.id}' must declare at least one role.`,
        { fatal: true }
      );
    }
    if (entry.kind !== "mock") {
      if (!entry.baseUrl.trim()) {
        throw new ProviderRegistryError(
          "PROVIDER_INVALID",
          `Provider '${entry.id}' must declare baseUrl.`,
          { fatal: true }
        );
      }
      if (!entry.declaredHosts.length) {
        throw new ProviderRegistryError(
          "PROVIDER_INVALID",
          `Provider '${entry.id}' must declare declaredHosts.`,
          { fatal: true }
        );
      }
    }
    if (!entry.secretRef.trim()) {
      throw new ProviderRegistryError(
        "PROVIDER_INVALID",
        `Provider '${entry.id}' must declare secretRef.`,
        { fatal: true }
      );
    }
    this.providers.set(entry.id, {
      ...entry,
      declaredHosts: [...entry.declaredHosts],
      roles: [...entry.roles],
    });
  }

  unregister(id: string): void {
    this.providers.delete(id);
    for (const role of PROVIDER_ROLES) {
      this.chains[role] = this.chains[role].filter((item) => item !== id);
    }
  }

  list(): RegisteredProvider[] {
    return [...this.providers.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): RegisteredProvider | undefined {
    return this.providers.get(id);
  }

  setFallbackChain(role: ProviderRole, ids: readonly string[]): void {
    this.chains[role] = [...ids];
  }

  roles(): Record<
    ProviderRole,
    { chain: string[]; providers: RegisteredProvider[] }
  > {
    const out = {} as Record<
      ProviderRole,
      { chain: string[]; providers: RegisteredProvider[] }
    >;
    for (const role of PROVIDER_ROLES) {
      out[role] = {
        chain: [...this.chains[role]],
        providers: this.list().filter((provider) => provider.roles.includes(role)),
      };
    }
    return out;
  }

  chainFor(role: ProviderRole): string[] {
    const configured = this.chains[role];
    if (configured.length > 0) return [...configured];
    return this.list()
      .filter((provider) => provider.roles.includes(role))
      .map((provider) => provider.id);
  }

  assertDeclaredHost(entry: RegisteredProvider, url: string): void {
    try {
      assertDeclaredOutboundHost(url, entry.declaredHosts, entry.id);
    } catch (err: unknown) {
      throw new ProviderRegistryError(
        PROVIDER_UNDECLARED_HOST,
        err instanceof Error
          ? err.message
          : `${PROVIDER_UNDECLARED_HOST}: undeclared outbound host.`,
        { fatal: true }
      );
    }
  }

  resolveSecret(entry: RegisteredProvider): string | undefined {
    if (!entry.secretRef || entry.secretRef === "none") return undefined;
    const resolved = resolveSecretRef(entry.secretRef, {
      env: this.options.env ?? process.env,
      homeDir: this.options.homeDir,
    });
    if (!resolved.ok) {
      throw new ProviderRegistryError(
        resolved.code,
        `Provider '${entry.id}' secret is unavailable.`,
        { fatal: true }
      );
    }
    return resolved.value;
  }

  secretStatus(entry: RegisteredProvider): string {
    return secretStatusForRef(entry.secretRef, {
      env: this.options.env ?? process.env,
      homeDir: this.options.homeDir,
    });
  }

  selectRoleForMessages(hasImages: boolean): ProviderRole {
    if (!hasImages) return "chat";
    const vision = this.chainFor("vision").filter((id) => {
      const provider = this.providers.get(id);
      return Boolean(provider?.roles.includes("vision"));
    });
    if (vision.length === 0) {
      throw new ProviderRegistryError(
        PROVIDER_VISION_UNAVAILABLE,
        "PROVIDER_VISION_UNAVAILABLE: No vision-capable provider is configured.",
        { fatal: true }
      );
    }
    return "vision";
  }

  async invokeRole<T>(
    role: ProviderRole,
    invoke: (provider: RegisteredProvider, secret: string | undefined) => Promise<T>,
    options: InvokeRoleOptions = {}
  ): Promise<ProviderInvokeResult<T>> {
    if (options.lockdown) {
      const error = new ProviderRegistryError(
        PROVIDER_INTEGRITY_LOCKDOWN,
        "INTEGRITY_LOCKDOWN: provider invocation is blocked.",
        { fatal: true }
      );
      this.audit(options, "block", error.code, error.message);
      throw error;
    }
    if (options.policyDenied) {
      const error = new ProviderRegistryError(
        PROVIDER_POLICY_DENIED,
        options.policyReason ?? "PROVIDER_POLICY_DENIED: provider invocation denied.",
        { fatal: true }
      );
      this.audit(options, "block", error.code, error.message);
      throw error;
    }

    const chain = this.chainFor(role);
    if (chain.length === 0) {
      const code =
        role === "vision" ? PROVIDER_VISION_UNAVAILABLE : PROVIDER_ROLE_UNAVAILABLE;
      throw new ProviderRegistryError(
        code,
        `No provider is configured for role '${role}'.`,
        { fatal: true }
      );
    }

    const skipped: ProviderSkip[] = [];
    const attempts: FallbackReceipt["attempts"] = [];
    let lastError: unknown;

    for (const id of chain) {
      const provider = this.providers.get(id);
      if (!provider) {
        const skip = {
          providerId: id,
          reason: `Provider '${id}' is not registered.`,
        };
        skipped.push(skip);
        attempts.push({
          providerId: id,
          outcome: "skipped",
          reason: skip.reason,
        });
        continue;
      }
      if (!provider.roles.includes(role) && !(role === "vision" && provider.roles.includes("vision"))) {
        const skip = {
          providerId: id,
          reason: `Provider '${id}' does not declare role '${role}'.`,
        };
        skipped.push(skip);
        attempts.push({
          providerId: id,
          outcome: "skipped",
          reason: skip.reason,
        });
        continue;
      }

      try {
        if (provider.kind !== "mock") {
          this.assertDeclaredHost(provider, provider.baseUrl);
        }
        const secret = this.resolveSecret(provider);
        const value = await invoke(provider, secret);
        const receipt: FallbackReceipt = {
          role,
          answeredBy: provider.id,
          skipped,
          attempts: [
            ...attempts,
            { providerId: provider.id, outcome: "answered" },
          ],
        };
        this.audit(
          options,
          "allow",
          skipped.length > 0 ? "PROVIDER_FALLBACK" : "PROVIDER_INVOKE",
          JSON.stringify({
            role,
            answeredBy: provider.id,
            skipped,
          })
        );
        return { value, receipt };
      } catch (err: unknown) {
        const secret = (() => {
          try {
            return this.resolveSecret(provider);
          } catch {
            return undefined;
          }
        })();
        const message = redactProviderSecret(
          err instanceof Error ? err.message : "Provider invocation failed.",
          secret
        );
        if (isFatalProviderFailure(err)) {
          attempts.push({
            providerId: provider.id,
            outcome: "blocked",
            reason: message,
          });
          const receipt: FallbackReceipt = {
            role,
            answeredBy: null,
            skipped,
            attempts,
          };
          this.audit(
            options,
            "block",
            err instanceof ProviderRegistryError
              ? err.code
              : PROVIDER_UNDECLARED_HOST,
            JSON.stringify({ role, receipt, error: message })
          );
          throw err instanceof ProviderRegistryError
            ? err
            : new ProviderRegistryError(
                PROVIDER_UNDECLARED_HOST,
                message,
                { fatal: true }
              );
        }
        lastError = err;
        const status =
          err && typeof err === "object" && "status" in err
            ? Number((err as { status?: unknown }).status)
            : undefined;
        if (!isTransientProviderFailure(err, status)) {
          attempts.push({
            providerId: provider.id,
            outcome: "blocked",
            reason: message,
          });
          throw err;
        }
        skipped.push({
          providerId: provider.id,
          reason: message,
          code: "TRANSIENT",
        });
        attempts.push({
          providerId: provider.id,
          outcome: "failover",
          reason: message,
        });
      }
    }

    const receipt: FallbackReceipt = {
      role,
      answeredBy: null,
      skipped,
      attempts,
    };
    this.audit(
      options,
      "block",
      PROVIDER_FALLBACK_EXHAUSTED,
      JSON.stringify({ role, receipt })
    );
    throw new ProviderRegistryError(
      PROVIDER_FALLBACK_EXHAUSTED,
      lastError instanceof Error
        ? redactProviderSecret(lastError.message, undefined)
        : `All providers failed for role '${role}'.`,
      { fatal: true }
    );
  }

  async health(id?: string): Promise<ProviderHealthResult[]> {
    const targets = id
      ? [this.providers.get(id)].filter((item): item is RegisteredProvider =>
          Boolean(item)
        )
      : this.list();
    const results: ProviderHealthResult[] = [];
    for (const provider of targets) {
      results.push(await this.checkHealth(provider));
    }
    return results;
  }

  private async checkHealth(
    provider: RegisteredProvider
  ): Promise<ProviderHealthResult> {
    const started = Date.now();
    if (provider.kind === "mock") {
      return { id: provider.id, ok: true, latencyMs: Date.now() - started };
    }
    try {
      this.assertDeclaredHost(provider, provider.baseUrl);
      const secret = this.resolveSecret(provider);
      const fetchImpl = this.options.fetch ?? fetch;
      const controller = new AbortController();
      const timeoutMs = provider.timeoutMs ?? 5_000;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers: Record<string, string> = { Accept: "application/json" };
        if (secret) headers.Authorization = `Bearer ${secret}`;
        const url = `${provider.baseUrl.replace(/\/+$/, "")}/models`;
        this.assertDeclaredHost(provider, url);
        const res = await fetchImpl(url, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        return {
          id: provider.id,
          ok: res.ok,
          latencyMs: Date.now() - started,
          ...(res.ok
            ? {}
            : {
                error: redactProviderSecret(
                  `Provider health failed (HTTP ${res.status}).`,
                  secret
                ),
              }),
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err: unknown) {
      const secret = (() => {
        try {
          return this.resolveSecret(provider);
        } catch {
          return undefined;
        }
      })();
      return {
        id: provider.id,
        ok: false,
        latencyMs: Date.now() - started,
        error: redactProviderSecret(
          err instanceof Error ? err.message : "Provider health failed.",
          secret
        ),
      };
    }
  }

  private audit(
    options: ProviderRegistryAudit,
    outcome: "allow" | "block",
    code: string,
    reason: string
  ): void {
    options.audit?.append({
      sessionId: options.sessionId ?? "gateway",
      agentId: options.agentId ?? "operator",
      toolName: "providers.invoke",
      hookId: "providers",
      outcome,
      code,
      reason,
    });
  }
}

export function requestHost(url: string): string {
  return hostOf(url);
}
