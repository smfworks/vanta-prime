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
export const PROVIDER_KINDS = [
  "openai-compatible",
  "anthropic-compatible",
  "local-http",
  "mock",
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const PROVIDER_ROLES = ["chat", "vision", "embeddings", "media"] as const;
export type ProviderRole = (typeof PROVIDER_ROLES)[number];

export const DEFAULT_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;
export const DEFAULT_MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const PROVIDER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PLUGIN_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function isHttpProviderKind(kind: string): boolean {
  return kind !== "mock";
}

export function hostnameFromBaseUrl(baseUrl: string): string | undefined {
  try {
    const parsed = new URL(baseUrl);
    return parsed.hostname || undefined;
  } catch {
    return undefined;
  }
}

export function defaultDeclaredHosts(kind: string, baseUrl: string): string[] {
  if (kind === "mock") return [];
  const host = hostnameFromBaseUrl(baseUrl);
  return host ? [host] : [];
}

export function normalizeProviderSecretRef(
  apiKeyRef: string | undefined,
  secretRef: string | undefined
): string {
  const left = apiKeyRef?.trim();
  const right = secretRef?.trim();
  if (left && right && left !== right) {
    throw new SettingsValidationError(
      SECRET_REF_REQUIRED,
      `${SECRET_REF_REQUIRED}: apiKeyRef and secretRef must match when both are set.`
    );
  }
  return left || right || "none";
}

export const ProviderRoleSchema = z.enum(PROVIDER_ROLES);

export const ProviderEntrySchema = z
  .object({
    id: z
      .string()
      .regex(PROVIDER_ID, "Provider id must be a kebab-case slug."),
    label: z.string().min(1),
    kind: z
      .string()
      .min(1)
      .refine(
        (kind) =>
          (PROVIDER_KINDS as readonly string[]).includes(kind) ||
          PLUGIN_KIND.test(kind),
        "Provider kind must be a known kind or a kebab-case plugin-supplied kind."
      )
      .default("openai-compatible"),
    baseUrl: z.string().default(""),
    model: z.string().min(1),
    maxTokens: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
    apiKeyRef: z.string().optional(),
    secretRef: z.string().optional(),
    roles: z.array(ProviderRoleSchema).min(1).default(["chat"]),
    declaredHosts: z.array(z.string().min(1)).optional(),
  })
  .superRefine((entry, ctx) => {
    if (isHttpProviderKind(entry.kind)) {
      const baseUrl = entry.baseUrl.trim();
      if (!baseUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `baseUrl must be a non-empty URL for ${entry.kind} providers.`,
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
    const refs = [entry.apiKeyRef, entry.secretRef];
    for (const [index, ref] of refs.entries()) {
      if (ref === undefined) continue;
      try {
        assertApiKeyRef(ref);
      } catch (err: unknown) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            err instanceof Error
              ? err.message
              : `${SECRET_REF_REQUIRED}: secret references must be env:NAME, file:PATH, or none.`,
          path: [index === 0 ? "apiKeyRef" : "secretRef"],
        });
      }
    }
    if (
      entry.apiKeyRef !== undefined &&
      entry.secretRef !== undefined &&
      entry.apiKeyRef.trim() !== entry.secretRef.trim()
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${SECRET_REF_REQUIRED}: apiKeyRef and secretRef must match when both are set.`,
        path: ["secretRef"],
      });
    }
  })
  .transform((entry) => {
    const secretRef = normalizeProviderSecretRef(entry.apiKeyRef, entry.secretRef);
    const declaredHosts =
      entry.declaredHosts && entry.declaredHosts.length > 0
        ? entry.declaredHosts.map((host) => host.trim().toLowerCase())
        : defaultDeclaredHosts(entry.kind, entry.baseUrl);
    return {
      ...entry,
      apiKeyRef: secretRef === "none" ? entry.apiKeyRef : secretRef,
      secretRef,
      declaredHosts,
    };
  })
  .superRefine((entry, ctx) => {
    if (!isHttpProviderKind(entry.kind)) return;
    const host = hostnameFromBaseUrl(entry.baseUrl);
    if (!host) return;
    if (!entry.declaredHosts.includes(host.toLowerCase())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `UNDECLARED_OUTBOUND_HOST: baseUrl host '${host}' is not listed in declaredHosts.`,
        path: ["declaredHosts"],
      });
    }
  });

export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

export const DEFAULT_PROVIDER_ENTRY: ProviderEntry = {
  id: DEFAULT_PROVIDER_ID,
  label: "Local OpenAI-compatible",
  kind: "openai-compatible",
  baseUrl: DEFAULT_PROVIDER_BASE_URL,
  model: DEFAULT_PROVIDER_MODEL,
  roles: ["chat"],
  declaredHosts: ["127.0.0.1"],
  secretRef: "none",
  apiKeyRef: "none",
};

export const FallbackChainsSchema = z
  .object({
    chat: z.array(z.string().min(1)).optional(),
    vision: z.array(z.string().min(1)).optional(),
    embeddings: z.array(z.string().min(1)).optional(),
    media: z.array(z.string().min(1)).optional(),
  })
  .default({});

export type FallbackChains = z.infer<typeof FallbackChainsSchema>;

export const MultimodalConfigSchema = z
  .object({
    maxImageBytes: z.number().int().positive().default(DEFAULT_MAX_IMAGE_BYTES),
    allowedMimeTypes: z
      .array(z.string().min(1))
      .default([...DEFAULT_IMAGE_MIME_TYPES]),
  })
  .default({
    maxImageBytes: DEFAULT_MAX_IMAGE_BYTES,
    allowedMimeTypes: [...DEFAULT_IMAGE_MIME_TYPES],
  });

export type MultimodalConfig = z.infer<typeof MultimodalConfigSchema>;

export function defaultFallbackChains(
  entries: Array<Pick<ProviderEntry, "id" | "roles">>,
  activeId: string
): Required<FallbackChains> {
  const idsFor = (role: ProviderRole): string[] =>
    entries.filter((entry) => entry.roles.includes(role)).map((entry) => entry.id);
  const chatIds = idsFor("chat");
  return {
    chat: chatIds.includes(activeId) ? [activeId] : chatIds.slice(0, 1),
    vision: idsFor("vision"),
    embeddings: idsFor("embeddings"),
    media: idsFor("media"),
  };
}

export const ProvidersConfigSchema = z
  .object({
    activeId: z.string().min(1).default(DEFAULT_PROVIDER_ID),
    entries: z.array(ProviderEntrySchema).default([DEFAULT_PROVIDER_ENTRY]),
    fallbackChains: FallbackChainsSchema.optional(),
    multimodal: MultimodalConfigSchema.optional(),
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
    const chains = providers.fallbackChains ?? {};
    for (const role of PROVIDER_ROLES) {
      const chain = chains[role];
      if (!chain) continue;
      for (const [index, id] of chain.entries()) {
        if (!ids.has(id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `fallbackChains.${role} references unknown provider '${id}'.`,
            path: ["fallbackChains", role, index],
          });
        }
      }
    }
  })
  .transform((providers) => {
    const defaults = defaultFallbackChains(providers.entries, providers.activeId);
    const given = providers.fallbackChains ?? {};
    return {
      ...providers,
      fallbackChains: {
        chat: given.chat ?? defaults.chat,
        vision: given.vision ?? defaults.vision,
        embeddings: given.embeddings ?? defaults.embeddings,
        media: given.media ?? defaults.media,
      },
      multimodal: providers.multimodal ?? {
        maxImageBytes: DEFAULT_MAX_IMAGE_BYTES,
        allowedMimeTypes: [...DEFAULT_IMAGE_MIME_TYPES],
      },
    };
  });

export type ProvidersConfig = z.infer<typeof ProvidersConfigSchema>;

export function defaultProvidersConfig(): ProvidersConfig {
  return ProvidersConfigSchema.parse({
    activeId: DEFAULT_PROVIDER_ID,
    entries: [{ ...DEFAULT_PROVIDER_ENTRY }],
  });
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
    if ("secret" in row && row.secret !== undefined) {
      throw new SettingsValidationError(
        SECRET_REF_REQUIRED,
        `${SECRET_REF_REQUIRED}: plaintext secrets must never be stored. Use secretRef or apiKeyRef (env:NAME, file:PATH, or none).`
      );
    }
    if (typeof row.apiKeyRef === "string") {
      assertApiKeyRef(row.apiKeyRef);
    }
    if (typeof row.secretRef === "string") {
      assertApiKeyRef(row.secretRef);
    }
  }
}

export interface ResolveActiveProviderOverrides extends ResolveSecretRefOptions {
  providerId?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiKeyRef?: string;
  secretRef?: string;
  kind?: ProviderKind | string;
  /** When true, VANTA_LLM_* env vars overlay the resolved provider. Default true. */
  applyEnvOverrides?: boolean;
}

export interface ResolvedProvider {
  id: string;
  label: string;
  kind: ProviderKind | string;
  baseUrl: string;
  model: string;
  maxTokens?: number;
  timeoutMs?: number;
  apiKeyRef?: string;
  secretRef: string;
  apiKey?: string;
  roles: ProviderRole[];
  declaredHosts: string[];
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
      overrides.secretRef ||
      overrides.kind
  );

  let source: ResolvedProvider["source"] = hasConfigured ? "settings" : "env";
  let id = selected?.id ?? DEFAULT_PROVIDER_ID;
  let label = selected?.label ?? "Local OpenAI-compatible";
  let kind: string = selected?.kind ?? "openai-compatible";
  let baseUrl = selected?.baseUrl || DEFAULT_PROVIDER_BASE_URL;
  let model = selected?.model ?? DEFAULT_PROVIDER_MODEL;
  let maxTokens = selected?.maxTokens;
  let timeoutMs = selected?.timeoutMs;
  let apiKeyRef = selected?.apiKeyRef ?? selected?.secretRef;
  let secretRef = selected?.secretRef ?? selected?.apiKeyRef ?? "none";
  let roles: ProviderRole[] = selected?.roles ?? ["chat"];
  let declaredHosts = selected?.declaredHosts ?? defaultDeclaredHosts(kind, baseUrl);
  const declaredHostsExplicit = Boolean(selected?.declaredHosts?.length);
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
    if (overrides.apiKeyRef !== undefined) {
      apiKeyRef = overrides.apiKeyRef;
      secretRef = overrides.apiKeyRef;
    }
    if (overrides.secretRef !== undefined) {
      secretRef = overrides.secretRef;
      apiKeyRef = overrides.secretRef;
    }
    if (overrides.apiKey !== undefined) apiKey = overrides.apiKey;
    source = "override";
  }

  if (isHttpProviderKind(kind) && !baseUrl.trim()) {
    throw new SettingsValidationError(
      "PROVIDER_BASE_URL_REQUIRED",
      `baseUrl must be a non-empty URL for ${kind} providers.`
    );
  }

  if (!declaredHostsExplicit || source === "env" || source === "override") {
    const derived = defaultDeclaredHosts(kind, baseUrl);
    if (!declaredHostsExplicit) {
      declaredHosts = derived;
    } else if (source === "env" || source === "override") {
      const host = hostnameFromBaseUrl(baseUrl);
      if (host && !declaredHosts.map((item) => item.toLowerCase()).includes(host.toLowerCase())) {
        throw new SettingsValidationError(
          "UNDECLARED_OUTBOUND_HOST",
          `UNDECLARED_OUTBOUND_HOST: host '${host}' is not listed in declaredHosts for provider '${id}'.`
        );
      }
    }
  } else {
    const host = hostnameFromBaseUrl(baseUrl);
    if (host && !declaredHosts.map((item) => item.toLowerCase()).includes(host.toLowerCase())) {
      throw new SettingsValidationError(
        "UNDECLARED_OUTBOUND_HOST",
        `UNDECLARED_OUTBOUND_HOST: host '${host}' is not listed in declaredHosts for provider '${id}'.`
      );
    }
  }

  let secretStatus: SecretStatus = "none";
  if (apiKey) {
    secretStatus = "resolved";
  } else if (apiKeyRef && apiKeyRef !== "none") {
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
    kind: kind as ProviderKind,
    baseUrl,
    model,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(apiKeyRef && apiKeyRef !== "none" ? { apiKeyRef } : {}),
    secretRef: secretRef || "none",
    ...(apiKey ? { apiKey } : {}),
    roles,
    declaredHosts,
    source,
    secretStatus,
  };
}

export interface ProviderListEntry extends Omit<ProviderEntry, "apiKeyRef"> {
  apiKeyRef?: string;
  secretRef: string;
  secretStatus: SecretStatus;
}

export function listProviders(
  settings: ProviderSettingsLike,
  options: ResolveSecretRefOptions = {}
): {
  activeId: string;
  entries: ProviderListEntry[];
  fallbackChains: Required<FallbackChains>;
} {
  const providers = settings.providers ?? defaultProvidersConfig();
  const fallbackChains = {
    chat: providers.fallbackChains?.chat ?? defaultFallbackChains(providers.entries, providers.activeId).chat,
    vision:
      providers.fallbackChains?.vision ??
      defaultFallbackChains(providers.entries, providers.activeId).vision,
    embeddings:
      providers.fallbackChains?.embeddings ??
      defaultFallbackChains(providers.entries, providers.activeId).embeddings,
    media:
      providers.fallbackChains?.media ??
      defaultFallbackChains(providers.entries, providers.activeId).media,
  };
  return {
    activeId: providers.activeId,
    fallbackChains,
    entries: providers.entries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      kind: entry.kind,
      baseUrl: entry.baseUrl,
      model: entry.model,
      roles: entry.roles ?? ["chat"],
      declaredHosts:
        entry.declaredHosts ?? defaultDeclaredHosts(entry.kind, entry.baseUrl),
      secretRef: entry.secretRef ?? entry.apiKeyRef ?? "none",
      ...(entry.maxTokens !== undefined ? { maxTokens: entry.maxTokens } : {}),
      ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
      ...(entry.apiKeyRef ? { apiKeyRef: entry.apiKeyRef } : {}),
      secretStatus: secretStatusForRef(entry.secretRef ?? entry.apiKeyRef, options),
    })),
  };
}

export function listProviderRoles(settings: ProviderSettingsLike): {
  roles: Record<ProviderRole, { chain: string[]; providers: string[] }>;
} {
  const listed = listProviders(settings);
  const roles = {} as Record<ProviderRole, { chain: string[]; providers: string[] }>;
  for (const role of PROVIDER_ROLES) {
    roles[role] = {
      chain: listed.fallbackChains[role],
      providers: listed.entries
        .filter((entry) => entry.roles.includes(role))
        .map((entry) => entry.id),
    };
  }
  return { roles };
}

export const UNDECLARED_OUTBOUND_HOST = "UNDECLARED_OUTBOUND_HOST";

export function assertDeclaredOutboundHost(
  urlOrHost: string,
  declaredHosts: readonly string[],
  providerId?: string
): void {
  let host = urlOrHost.trim().toLowerCase();
  try {
    if (urlOrHost.includes("://")) {
      host = new URL(urlOrHost).hostname.toLowerCase();
    }
  } catch {
    throw new SettingsValidationError(
      UNDECLARED_OUTBOUND_HOST,
      `${UNDECLARED_OUTBOUND_HOST}: '${urlOrHost}' is not a valid outbound URL.`
    );
  }
  const allowed = declaredHosts.map((item) => item.trim().toLowerCase());
  if (!host || !allowed.includes(host)) {
    throw new SettingsValidationError(
      UNDECLARED_OUTBOUND_HOST,
      `${UNDECLARED_OUTBOUND_HOST}: host '${host || urlOrHost}' is not listed in declaredHosts${
        providerId ? ` for provider '${providerId}'` : ""
      }.`
    );
  }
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
  kind?: ProviderKind | string;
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
