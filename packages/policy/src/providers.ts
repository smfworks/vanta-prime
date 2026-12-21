import { z } from "zod";
import {
  SettingsValidationError,
  SECRET_REF_REQUIRED,
  assertApiKeyRef,
  resolveSecretRef,
  secretStatusForRef,
  type ResolveSecretRefOptions,
  type SecretStatus,
} from "./secrets.js";

export const DEFAULT_PROVIDER_ID = "local-default";
export const DEFAULT_PROVIDER_BASE_URL = "http://127.0.0.1:11434/v1";
export const DEFAULT_PROVIDER_MODEL = "llama3.3";
export const PROVIDER_KINDS = ["openai-compatible", "mock"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

const PROVIDER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const ProviderEntrySchema = z
  .object({
    id: z
      .string()
      .regex(PROVIDER_ID, "Provider id must be a kebab-case slug."),
    label: z.string().min(1),
    kind: z.enum(PROVIDER_KINDS).default("openai-compatible"),
    baseUrl: z.string().default(""),
    model: z.string().min(1),
    maxTokens: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
    apiKeyRef: z.string().optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.kind === "openai-compatible") {
      const baseUrl = entry.baseUrl.trim();
      if (!baseUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "baseUrl must be a non-empty URL for openai-compatible providers.",
          path: ["baseUrl"],
        });
      } else {
        try {
          const parsed = new URL(baseUrl);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: "baseUrl must be an http(s) URL.",
              path: ["baseUrl"],
            });
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "baseUrl must be a valid URL.",
            path: ["baseUrl"],
          });
        }
      }
    }
    if (entry.apiKeyRef !== undefined) {
      try {
        assertApiKeyRef(entry.apiKeyRef);
      } catch (err: unknown) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            err instanceof Error
              ? err.message
              : `${SECRET_REF_REQUIRED}: apiKeyRef must be a secret reference.`,
          path: ["apiKeyRef"],
        });
      }
    }
  });

export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

export const DEFAULT_PROVIDER_ENTRY: ProviderEntry = {
  id: DEFAULT_PROVIDER_ID,
  label: "Local OpenAI-compatible",
  kind: "openai-compatible",
  baseUrl: DEFAULT_PROVIDER_BASE_URL,
  model: DEFAULT_PROVIDER_MODEL,
};

export const ProvidersConfigSchema = z
  .object({
    activeId: z.string().min(1).default(DEFAULT_PROVIDER_ID),
    entries: z.array(ProviderEntrySchema).default([DEFAULT_PROVIDER_ENTRY]),
  })
  .superRefine((providers, ctx) => {
    const ids = new Set<string>();
    for (const [index, entry] of providers.entries.entries()) {
      if (ids.has(entry.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Provider id '${entry.id}' is duplicated.`,
          path: ["entries", index, "id"],
        });
      }
      ids.add(entry.id);
    }
    if (providers.entries.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one provider entry is required.",
        path: ["entries"],
      });
      return;
    }
    if (!ids.has(providers.activeId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `activeId '${providers.activeId}' does not match any provider entry.`,
        path: ["activeId"],
      });
    }
  });

export type ProvidersConfig = z.infer<typeof ProvidersConfigSchema>;

export function defaultProvidersConfig(): ProvidersConfig {
  return {
    activeId: DEFAULT_PROVIDER_ID,
    entries: [{ ...DEFAULT_PROVIDER_ENTRY }],
  };
}

export function rejectRawProviderSecrets(input: unknown): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const providers = (input as { providers?: unknown }).providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) return;
  const entries = (providers as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    if ("apiKey" in row && row.apiKey !== undefined) {
      throw new SettingsValidationError(
        SECRET_REF_REQUIRED,
        `${SECRET_REF_REQUIRED}: plaintext API keys must never be stored. Use apiKeyRef (env:NAME, file:PATH, or none).`
      );
    }
    if (typeof row.apiKeyRef === "string") {
      assertApiKeyRef(row.apiKeyRef);
    }
  }
}

export interface ResolveActiveProviderOverrides extends ResolveSecretRefOptions {
  providerId?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiKeyRef?: string;
  kind?: ProviderKind;
  /** When true, VANTA_LLM_* env vars overlay the resolved provider. Default true. */
  applyEnvOverrides?: boolean;
}

export interface ResolvedProvider {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  maxTokens?: number;
  timeoutMs?: number;
  apiKeyRef?: string;
  apiKey?: string;
  source: "settings" | "env" | "override";
  secretStatus: SecretStatus;
}

export interface ProviderSettingsLike {
  providers?: ProvidersConfig;
}

function envLlmUrl(env: NodeJS.ProcessEnv): string | undefined {
  const url = env.VANTA_LLM_URL?.trim() || env.VANTA_LLM_BASE_URL?.trim();
  return url || undefined;
}

function envOverridesPresent(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    envLlmUrl(env) || env.VANTA_LLM_MODEL?.trim() || env.VANTA_LLM_API_KEY
  );
}

function configuredProvider(
  settings: ProviderSettingsLike,
  providerId?: string
): ProviderEntry | undefined {
  const providers = settings.providers;
  if (!providers || providers.entries.length === 0) return undefined;
  const id = providerId ?? providers.activeId;
  return providers.entries.find((entry) => entry.id === id);
}

/**
 * Resolves the active model provider from settings.json first. Environment
 * variables overlay the result only when they are set, or when no configured
 * provider exists.
 */
export function resolveActiveProvider(
  settings: ProviderSettingsLike,
  overrides: ResolveActiveProviderOverrides = {}
): ResolvedProvider {
  const env = overrides.env ?? process.env;
  const applyEnv = overrides.applyEnvOverrides !== false;
  const selected = configuredProvider(settings, overrides.providerId);
  const hasConfigured = Boolean(selected);
  const explicitFieldOverride = Boolean(
    overrides.baseUrl ||
      overrides.model ||
      overrides.apiKey ||
      overrides.apiKeyRef ||
      overrides.kind
  );

  let source: ResolvedProvider["source"] = hasConfigured ? "settings" : "env";
  let id = selected?.id ?? DEFAULT_PROVIDER_ID;
  let label = selected?.label ?? "Local OpenAI-compatible";
  let kind: ProviderKind = selected?.kind ?? "openai-compatible";
  let baseUrl = selected?.baseUrl || DEFAULT_PROVIDER_BASE_URL;
  let model = selected?.model ?? DEFAULT_PROVIDER_MODEL;
  let maxTokens = selected?.maxTokens;
  let timeoutMs = selected?.timeoutMs;
  let apiKeyRef = selected?.apiKeyRef;
  let apiKey: string | undefined;

  if (!hasConfigured || (applyEnv && envOverridesPresent(env))) {
    const envUrl = envLlmUrl(env);
    const envModel = env.VANTA_LLM_MODEL?.trim();
    const envKey = env.VANTA_LLM_API_KEY;
    if (!hasConfigured) {
      if (envUrl) baseUrl = envUrl;
      if (envModel) model = envModel;
      if (envKey) apiKey = envKey;
      source = envOverridesPresent(env) ? "env" : "settings";
    } else if (applyEnv) {
      if (envUrl) {
        baseUrl = envUrl;
        source = "env";
      }
      if (envModel) {
        model = envModel;
        source = "env";
      }
      if (envKey) {
        apiKey = envKey;
        source = "env";
      }
    }
  }

  if (explicitFieldOverride) {
    if (overrides.kind) kind = overrides.kind;
    if (overrides.baseUrl) baseUrl = overrides.baseUrl;
    if (overrides.model) model = overrides.model;
    if (overrides.apiKeyRef !== undefined) apiKeyRef = overrides.apiKeyRef;
    if (overrides.apiKey !== undefined) apiKey = overrides.apiKey;
    source = "override";
  }

  if (kind === "openai-compatible" && !baseUrl.trim()) {
    throw new SettingsValidationError(
      "PROVIDER_BASE_URL_REQUIRED",
      "baseUrl must be a non-empty URL for openai-compatible providers."
    );
  }

  let secretStatus: SecretStatus = "none";
  if (apiKey) {
    secretStatus = "resolved";
  } else if (apiKeyRef) {
    const resolved = resolveSecretRef(apiKeyRef, {
      env,
      homeDir: overrides.homeDir,
    });
    secretStatus = secretStatusForRef(apiKeyRef, {
      env,
      homeDir: overrides.homeDir,
    });
    if (resolved.ok) apiKey = resolved.value;
  }

  return {
    id,
    label,
    kind,
    baseUrl,
    model,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(apiKeyRef ? { apiKeyRef } : {}),
    ...(apiKey ? { apiKey } : {}),
    source,
    secretStatus,
  };
}

export interface ProviderListEntry extends Omit<ProviderEntry, "apiKeyRef"> {
  apiKeyRef?: string;
  secretStatus: SecretStatus;
}

export function listProviders(
  settings: ProviderSettingsLike,
  options: ResolveSecretRefOptions = {}
): { activeId: string; entries: ProviderListEntry[] } {
  const providers = settings.providers ?? defaultProvidersConfig();
  return {
    activeId: providers.activeId,
    entries: providers.entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      kind: entry.kind,
      baseUrl: entry.baseUrl,
      model: entry.model,
      ...(entry.maxTokens !== undefined ? { maxTokens: entry.maxTokens } : {}),
      ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
      ...(entry.apiKeyRef ? { apiKeyRef: entry.apiKeyRef } : {}),
      secretStatus: secretStatusForRef(entry.apiKeyRef, options),
    })),
  };
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<{
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
}>;

export interface TestProviderConnectionInput {
  baseUrl: string;
  model: string;
  kind?: ProviderKind;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface TestProviderConnectionResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  error?: string;
}

function redactSecret(text: string, secret: string | undefined): string {
  if (!secret || secret.length < 8) return text;
  return text.split(secret).join("[REDACTED]");
}

async function readErrorBody(res: {
  text?: () => Promise<string>;
}): Promise<string> {
  if (typeof res.text !== "function") return "";
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return "";
  }
}

/**
 * Lightweight bounded reachability check for a provider endpoint.
 */
export async function testProviderConnection(
  input: TestProviderConnectionInput
): Promise<TestProviderConnectionResult> {
  const started = Date.now();
  const model = input.model;
  if (input.kind === "mock") {
    return { ok: true, latencyMs: Date.now() - started, model };
  }

  const timeoutMs = input.timeoutMs ?? 5_000;
  const fetchImpl = input.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const baseUrl = input.baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const modelsRes = await fetchImpl(`${baseUrl}/models`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (modelsRes.ok) {
      return { ok: true, latencyMs: Date.now() - started, model };
    }

    const completionRes = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
      signal: controller.signal,
    });
    if (completionRes.ok) {
      return { ok: true, latencyMs: Date.now() - started, model };
    }

    const detail = await readErrorBody(completionRes);
    const modelsDetail = await readErrorBody(modelsRes);
    const error = redactSecret(
      `Provider test failed (models HTTP ${modelsRes.status}${
        modelsDetail ? `: ${modelsDetail}` : ""
      }; completions HTTP ${completionRes.status}${detail ? `: ${detail}` : ""})`,
      input.apiKey
    );
    return { ok: false, latencyMs: Date.now() - started, model, error };
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Provider test failed.";
    return {
      ok: false,
      latencyMs: Date.now() - started,
      model,
      error: redactSecret(message, input.apiKey),
    };
  } finally {
    clearTimeout(timer);
  }
}
