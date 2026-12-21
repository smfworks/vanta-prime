import {
  resolveActiveProvider,
  testProviderConnection,
  type FetchLike,
  type ProviderKind,
  type ResolvedProvider,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  MockProvider,
  OpenAiCompatibleProvider,
  type LlmProvider,
} from "@vanta-prime/runtime";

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
  return new OpenAiCompatibleProvider({
    id: resolved.id,
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    maxTokens: resolved.maxTokens,
    timeoutMs: resolved.timeoutMs,
  });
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

  return testProviderConnection({
    baseUrl: resolved.baseUrl,
    model: resolved.model,
    kind: resolved.kind,
    apiKey: resolved.apiKey,
    timeoutMs: resolved.timeoutMs ?? 5_000,
    fetch: input.fetch,
  });
}
