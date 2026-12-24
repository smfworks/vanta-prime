import {
  resolveActiveProvider,
  testProviderConnection,
  type AuditLog,
  type FetchLike,
  type ProviderKind,
  type ResolvedProvider,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  AnthropicCompatibleProvider,
  MockProvider,
  OpenAiCompatibleProvider,
  messagesHaveImages,
  type LlmCompletionRequest,
  type LlmCompletionResponse,
  type LlmProvider,
} from "@vanta-prime/runtime";
import {
  ProviderRegistry,
  invokeRoleHttp,
  type FallbackReceipt,
} from "@vanta-prime/backends";

function embeddingFromPayload(value: unknown): number[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const record = value as { data?: unknown; embedding?: unknown };
  if (Array.isArray(record.embedding) && record.embedding.every((item) => typeof item === "number")) {
    return record.embedding as number[];
  }
  if (Array.isArray(record.data) && record.data[0] && typeof record.data[0] === "object") {
    const first = record.data[0] as { embedding?: unknown };
    if (Array.isArray(first.embedding) && first.embedding.every((item) => typeof item === "number")) {
      return first.embedding as number[];
    }
  }
  return [];
}

export async function embedTextWithRegistry(
  registry: ProviderRegistry,
  text: string,
  options: {
    lockdown?: boolean;
    audit?: AuditLog;
    fetch?: typeof fetch;
  } = {}
): Promise<number[]> {
  if (registry.chainFor("embeddings").length === 0) return [];
  const invoked = await invokeRoleHttp(
    registry,
    "embeddings",
    { input: text },
    {
      lockdown: options.lockdown,
      audit: options.audit,
      fetch: options.fetch,
    }
  );
  return embeddingFromPayload(invoked.value);
}

export interface GatewayProviderOverrides {
  provider?: LlmProvider;
  llmBaseUrl?: string;
  llmApiKey?: string;
  model?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}

export function resolveGatewayProvider(
  settings: VantaSecuritySettings,
  overrides: GatewayProviderOverrides = {}
): ResolvedProvider {
  return resolveActiveProvider(settings, {
    env: overrides.env ?? process.env,
    homeDir: overrides.homeDir,
    applyEnvOverrides: true,
    ...(overrides.llmBaseUrl ? { baseUrl: overrides.llmBaseUrl } : {}),
    ...(overrides.llmApiKey ? { apiKey: overrides.llmApiKey } : {}),
    ...(overrides.model ? { model: overrides.model } : {}),
  });
}

export function createLlmProviderFromResolved(
  resolved: ResolvedProvider
): LlmProvider {
  if (resolved.kind === "mock") {
    return new MockProvider(resolved.id);
  }
  if (resolved.kind === "anthropic-compatible") {
    return new AnthropicCompatibleProvider({
      id: resolved.id,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      maxTokens: resolved.maxTokens,
      timeoutMs: resolved.timeoutMs,
    });
  }
  return new OpenAiCompatibleProvider({
    id: resolved.id,
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    maxTokens: resolved.maxTokens,
    timeoutMs: resolved.timeoutMs,
  });
}

export function createRegistryFromSettings(
  settings: VantaSecuritySettings,
  options: { homeDir?: string; env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {}
): ProviderRegistry {
  return ProviderRegistry.fromSettings(settings, options);
}

export class RoleRoutingProvider implements LlmProvider {
  readonly id: string;
  lastReceipt: FallbackReceipt | undefined;

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly options: {
      audit?: AuditLog;
      isLockdown?: () => boolean;
      sessionId?: string;
      agentId?: string;
      botRoute?: {
        role: "chat" | "vision";
        models: Map<string, string>;
        onSelection: (provider: string, model: string) => void;
      };
    } = {}
  ) {
    this.id = "provider-registry";
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const route = this.options.botRoute;
    const role =
      route?.role ??
      this.registry.selectRoleForMessages(messagesHaveImages(req.messages));
    let started = false;
    const invoked = await this.registry.invokeRole(
      role,
      async (entry, secret) => {
        if (route && started) throw new Error("Partial completion cannot be retried.");
        const model = route?.models.get(entry.id) ?? entry.model ?? req.model;
        route?.onSelection(entry.id, model);
        const provider = createLlmProviderFromResolved({
          id: entry.id,
          label: entry.label ?? entry.id,
          kind: entry.kind,
          baseUrl: entry.baseUrl,
          model,
          maxTokens: entry.maxTokens,
          timeoutMs: entry.timeoutMs,
          secretRef: entry.secretRef,
          apiKey: secret,
          roles: entry.roles,
          declaredHosts: entry.declaredHosts,
          source: "settings",
          secretStatus: secret ? "resolved" : "none",
        });
        try {
          return await provider.complete({
            ...req,
            model,
            onTextDelta: req.onTextDelta
              ? (delta) => {
                  started = true;
                  req.onTextDelta?.(delta);
                }
              : undefined,
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Provider failed.";
          const statusMatch = /HTTP (\d{3})/.exec(message);
          if (statusMatch) {
            const wrapped = new Error(message) as Error & { status: number };
            wrapped.status = Number(statusMatch[1]);
            throw wrapped;
          }
          throw err;
        }
      },
      {
        lockdown: this.options.isLockdown?.() ?? false,
        audit: this.options.audit,
        sessionId: this.options.sessionId,
        agentId: this.options.agentId,
      }
    );
    this.lastReceipt = invoked.receipt;
    return invoked.value;
  }
}

export async function runProviderTest(input: {
  settings: VantaSecuritySettings;
  providerId?: string;
  candidate?: {
    baseUrl?: string;
    model?: string;
    apiKeyRef?: string;
    kind?: ProviderKind;
  };
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: FetchLike;
}): Promise<{ ok: boolean; latencyMs: number; model: string; error?: string }> {
  const resolved = resolveActiveProvider(input.settings, {
    env: input.env ?? process.env,
    homeDir: input.homeDir,
    applyEnvOverrides: input.candidate ? false : true,
    providerId: input.providerId,
    ...(input.candidate?.baseUrl ? { baseUrl: input.candidate.baseUrl } : {}),
    ...(input.candidate?.model ? { model: input.candidate.model } : {}),
    ...(input.candidate?.apiKeyRef !== undefined
      ? { apiKeyRef: input.candidate.apiKeyRef }
      : {}),
    ...(input.candidate?.kind ? { kind: input.candidate.kind } : {}),
  });

  if (resolved.kind !== "mock" && resolved.apiKeyRef && resolved.secretStatus !== "resolved" && resolved.secretStatus !== "none") {
    return {
      ok: false,
      latencyMs: 0,
      model: resolved.model,
      error: `Provider secret is ${resolved.secretStatus}.`,
    };
  }

  if (resolved.kind !== "mock") {
    const registry = createRegistryFromSettings(input.settings, {
      homeDir: input.homeDir,
      env: input.env,
    });
    const entry = registry.get(resolved.id);
    if (entry) {
      registry.assertDeclaredHost(entry, resolved.baseUrl);
    }
  }

  return testProviderConnection({
    baseUrl: resolved.baseUrl,
    model: resolved.model,
    kind: resolved.kind as ProviderKind,
    apiKey: resolved.apiKey,
    timeoutMs: resolved.timeoutMs ?? 5_000,
    fetch: input.fetch,
  });
}

export async function runProviderRoleInvoke(
  settings: VantaSecuritySettings,
  role: "chat" | "vision" | "embeddings" | "media",
  body: unknown,
  options: {
    homeDir?: string;
    fetch?: typeof fetch;
    audit?: AuditLog;
    lockdown?: boolean;
  } = {}
) {
  const registry = createRegistryFromSettings(settings, {
    homeDir: options.homeDir,
    fetch: options.fetch,
  });
  return invokeRoleHttp(registry, role, body, options);
}
