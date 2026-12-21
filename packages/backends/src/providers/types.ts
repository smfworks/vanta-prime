import type {
  FallbackChains,
  MultimodalConfig,
  ProviderRole,
} from "@vanta-prime/policy";

export type { FallbackChains, MultimodalConfig, ProviderRole };

export interface RegisteredProvider {
  id: string;
  kind: string;
  roles: ProviderRole[];
  baseUrl: string;
  declaredHosts: string[];
  secretRef: string;
  label?: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
  pluginId?: string;
}

export interface ProviderSkip {
  providerId: string;
  reason: string;
  code?: string;
}

export interface FallbackReceipt {
  role: ProviderRole;
  answeredBy: string | null;
  skipped: ProviderSkip[];
  attempts: Array<{
    providerId: string;
    outcome: "answered" | "failover" | "blocked" | "skipped";
    reason?: string;
  }>;
}

export interface ProviderInvokeResult<T> {
  value: T;
  receipt: FallbackReceipt;
}

export interface ProviderHealthResult {
  id: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface ProviderRegistryOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  multimodal?: MultimodalConfig;
}
