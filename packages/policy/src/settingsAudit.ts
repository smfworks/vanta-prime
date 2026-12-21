import crypto from "node:crypto";
import type { AuditLog } from "./audit.js";
import { scrubSecrets } from "./hooks.js";
import {
  CAPABILITY_KEYS,
  type VantaSecuritySettings,
} from "./settings.js";

export const SETTINGS_CHANGED_CODE = "SETTINGS_CHANGED";
export const SETTINGS_UPDATED_CODE = "SETTINGS_UPDATED";

const SECRET_KEY_PATTERN =
  /^(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|token|private[_-]?key|llmApiKey)$/i;

export interface SettingsChangeDigest {
  changed: boolean;
  fields: string[];
  summary: string;
  beforeSha256: string;
  afterSha256: string;
  before: unknown;
  after: unknown;
}

export interface CommitAuditedSettingsChangeInput {
  audit: Pick<AuditLog, "append">;
  persist: (next: VantaSecuritySettings) => void;
  before: VantaSecuritySettings;
  after: VantaSecuritySettings;
  toolName: string;
  secrets?: readonly string[];
  sessionId?: string;
  agentId?: string;
  code?: string;
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input).sort()) {
      out[key] = canonicalValue(input[key]);
    }
    return out;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function redactExactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 8 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

function redactString(text: string, secrets: readonly string[]): string {
  return redactExactSecrets(scrubSecrets(text), secrets);
}

/**
 * Deep-clone a settings-like value and scrub secret-shaped strings plus any
 * exact configured secrets. Secret-named keys are replaced wholesale.
 */
export function redactSettingsValue(
  value: unknown,
  secrets: readonly string[] = []
): unknown {
  if (typeof value === "string") return redactString(value, secrets);
  if (Array.isArray(value)) {
    return value.map((item) => redactSettingsValue(item, secrets));
  }
  if (value && typeof value === "object") {
    const input = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(input)) {
      if (SECRET_KEY_PATTERN.test(key)) {
        out[key] = "[REDACTED]";
        continue;
      }
      out[key] = redactSettingsValue(nested, secrets);
    }
    return out;
  }
  return value;
}

export function redactSettingsSnapshot(
  settings: VantaSecuritySettings,
  secrets: readonly string[] = []
): VantaSecuritySettings {
  return redactSettingsValue(settings, secrets) as VantaSecuritySettings;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function collectChangedFields(
  before: VantaSecuritySettings,
  after: VantaSecuritySettings
): string[] {
  const fields: string[] = [];

  if (before.workspaceRoot !== after.workspaceRoot) {
    fields.push("workspaceRoot");
  }

  for (const key of CAPABILITY_KEYS) {
    const prev = before.capabilities[key];
    const next = after.capabilities[key];
    if (prev.enabled !== next.enabled) {
      fields.push(`capabilities.${key}.enabled`);
    }
    if ((prev.approval ?? null) !== (next.approval ?? null)) {
      fields.push(`capabilities.${key}.approval`);
    }
  }

  if (before.regulatory.enabled !== after.regulatory.enabled) {
    fields.push("regulatory.enabled");
  }
  if (
    before.regulatory.requireStrictCitations !==
    after.regulatory.requireStrictCitations
  ) {
    fields.push("regulatory.requireStrictCitations");
  }
  if (
    before.regulatory.failClosedOnNoSources !==
    after.regulatory.failClosedOnNoSources
  ) {
    fields.push("regulatory.failClosedOnNoSources");
  }
  if (!valuesEqual(before.regulatory.validatedSources, after.regulatory.validatedSources)) {
    fields.push("regulatory.validatedSources");
  }
  if (!valuesEqual(before.network.allowlist, after.network.allowlist)) {
    fields.push("network.allowlist");
  }
  if (!valuesEqual(before.blockedPathPatterns, after.blockedPathPatterns)) {
    fields.push("blockedPathPatterns");
  }
  if (before.providers.activeId !== after.providers.activeId) {
    fields.push("providers.activeId");
  }
  if (!valuesEqual(before.providers.entries, after.providers.entries)) {
    fields.push("providers.entries");
  }

  return fields;
}

function summarizeFields(
  fields: string[],
  before: VantaSecuritySettings,
  after: VantaSecuritySettings
): string {
  if (fields.length === 0) return "no settings fields changed";

  const parts: string[] = [];
  for (const field of fields) {
    if (field.startsWith("capabilities.") && field.endsWith(".enabled")) {
      const key = field.slice("capabilities.".length, -".enabled".length);
      const prev = before.capabilities[key as keyof typeof before.capabilities];
      const next = after.capabilities[key as keyof typeof after.capabilities];
      parts.push(`${key} enabled ${String(prev.enabled)} -> ${String(next.enabled)}`);
      continue;
    }
    if (field.startsWith("capabilities.") && field.endsWith(".approval")) {
      const key = field.slice("capabilities.".length, -".approval".length);
      const prev = before.capabilities[key as keyof typeof before.capabilities];
      const next = after.capabilities[key as keyof typeof after.capabilities];
      parts.push(
        `${key} approval ${String(prev.approval ?? "unset")} -> ${String(next.approval ?? "unset")}`
      );
      continue;
    }
    if (field === "regulatory.enabled") {
      parts.push(
        `Regulatory Mode ${before.regulatory.enabled ? "on" : "off"} -> ${after.regulatory.enabled ? "on" : "off"}`
      );
      continue;
    }
    if (field === "providers.activeId") {
      parts.push(
        `providers.activeId ${before.providers.activeId} -> ${after.providers.activeId}`
      );
      continue;
    }
    parts.push(field);
  }
  return parts.join("; ");
}

/**
 * Builds a redacted before/after digest of a settings mutation. Hashes cover
 * the redacted snapshots so the audit reason never commits to secret plaintext.
 */
export function buildSettingsChangeDigest(
  before: VantaSecuritySettings,
  after: VantaSecuritySettings,
  secrets: readonly string[] = []
): SettingsChangeDigest {
  const redactedBefore = redactSettingsSnapshot(before, secrets);
  const redactedAfter = redactSettingsSnapshot(after, secrets);
  const fields = collectChangedFields(before, after);
  return {
    changed: fields.length > 0,
    fields,
    summary: summarizeFields(fields, redactedBefore, redactedAfter),
    beforeSha256: sha256Hex(canonicalJson(redactedBefore)),
    afterSha256: sha256Hex(canonicalJson(redactedAfter)),
    before: redactedBefore,
    after: redactedAfter,
  };
}

export function formatSettingsChangedReason(digest: SettingsChangeDigest): string {
  return `${digest.summary} ${JSON.stringify({
    fields: digest.fields,
    beforeSha256: digest.beforeSha256,
    afterSha256: digest.afterSha256,
    before: digest.before,
    after: digest.after,
  })}`;
}

/**
 * Records a settings mutation in the hash-chained audit log, then persists.
 * No-op patches skip both the audit event and the write. If the audit append
 * throws, persist is never called (fail-closed).
 */
export function commitAuditedSettingsChange(
  input: CommitAuditedSettingsChangeInput
): { changed: boolean; digest: SettingsChangeDigest } {
  const secrets = input.secrets ?? [];
  const digest = buildSettingsChangeDigest(input.before, input.after, secrets);
  if (!digest.changed) {
    return { changed: false, digest };
  }

  const reason = formatSettingsChangedReason(digest);
  if (secrets.some((secret) => secret.length >= 8 && reason.includes(secret))) {
    throw new Error("Settings audit digest still contained a configured secret.");
  }

  input.audit.append({
    sessionId: input.sessionId ?? "gateway",
    agentId: input.agentId ?? "operator",
    toolName: input.toolName,
    hookId: "settings",
    outcome: "allow",
    code: input.code ?? SETTINGS_CHANGED_CODE,
    reason,
  });
  input.persist(input.after);
  return { changed: true, digest };
}
