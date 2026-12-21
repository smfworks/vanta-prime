import fs from "node:fs";
import path from "node:path";
import {
  CAPABILITY_KEYS,
  assertDeclaredOutboundHost,
  looksLikeRawSecret,
  parseSecretRef,
  type CapabilityKey,
} from "@vanta-prime/policy";
import { ChannelError } from "./errors.js";
import {
  CHANNEL_ADAPTER_KINDS,
  type ChannelAdapterKind,
  type ChannelConfig,
  type ChannelPublicView,
} from "./types.js";

const CHANNEL_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,127}$/;

export const DEFAULT_CHANNEL_ALLOWED_CAPABILITIES: readonly CapabilityKey[] = [];

function isAdapterKind(value: unknown): value is ChannelAdapterKind {
  return (
    typeof value === "string" &&
    (CHANNEL_ADAPTER_KINDS as readonly string[]).includes(value)
  );
}

function asStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      `${field} must be an array of strings.`
    );
  }
  return value.map((item) => item.trim()).filter((item) => item.length > 0);
}

function parseCapabilityList(value: unknown): CapabilityKey[] {
  const items = asStringArray(value, "allowedCapabilities");
  const allowed: CapabilityKey[] = [];
  for (const item of items) {
    if (!(CAPABILITY_KEYS as readonly string[]).includes(item)) {
      throw new ChannelError(
        "CHANNEL_CONFIG_INVALID",
        `Unknown allowed capability '${item}'.`
      );
    }
    allowed.push(item as CapabilityKey);
  }
  return allowed;
}

function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      `outboundUrl '${url}' is not a valid URL.`
    );
  }
}

export function parseChannelConfig(input: unknown): ChannelConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ChannelError("CHANNEL_CONFIG_INVALID", "Channel config must be an object.");
  }
  const row = input as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (!CHANNEL_ID_REGEX.test(id)) {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      `Channel id '${String(row.id ?? "")}' is invalid.`
    );
  }
  if (!isAdapterKind(row.adapter)) {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      `Channel '${id}' adapter must be webhook, slack, or discord.`
    );
  }
  const outboundUrl = typeof row.outboundUrl === "string" ? row.outboundUrl.trim() : "";
  if (!outboundUrl) {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      `Channel '${id}' requires outboundUrl.`
    );
  }
  const declaredHosts = asStringArray(row.declaredHosts, "declaredHosts");
  const hosts = declaredHosts.length > 0 ? declaredHosts : [hostFromUrl(outboundUrl)];
  try {
    assertDeclaredOutboundHost(outboundUrl, hosts, id);
  } catch (err: unknown) {
    throw new ChannelError(
      "UNDECLARED_OUTBOUND_HOST",
      err instanceof Error ? err.message : "Undeclared outbound host."
    );
  }

  const secretRef =
    typeof row.secretRef === "string" && row.secretRef.trim()
      ? row.secretRef.trim()
      : "none";
  const inboundSecretRef =
    typeof row.inboundSecretRef === "string" && row.inboundSecretRef.trim()
      ? row.inboundSecretRef.trim()
      : secretRef;
  for (const ref of [secretRef, inboundSecretRef]) {
    if (looksLikeRawSecret(ref)) {
      throw new ChannelError(
        "SECRET_REF_REQUIRED",
        "Channel secrets must be secret references (env:NAME, file:PATH, or none)."
      );
    }
    parseSecretRef(ref);
  }

  if (!Array.isArray(row.recipientAllowlist)) {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      `Channel '${id}' requires an explicit recipientAllowlist.`
    );
  }

  return {
    id,
    adapter: row.adapter,
    enabled: row.enabled !== false,
    recipientAllowlist: asStringArray(row.recipientAllowlist, "recipientAllowlist"),
    allowedCapabilities:
      row.allowedCapabilities === undefined
        ? [...DEFAULT_CHANNEL_ALLOWED_CAPABILITIES]
        : parseCapabilityList(row.allowedCapabilities),
    outboundUrl,
    declaredHosts: hosts,
    secretRef,
    inboundSecretRef,
  };
}

export function parseChannelConfigFile(input: unknown): ChannelConfig[] {
  const rows = Array.isArray(input)
    ? input
    : input && typeof input === "object" && Array.isArray((input as { channels?: unknown }).channels)
      ? ((input as { channels: unknown[] }).channels)
      : null;
  if (!rows) {
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      "channels.json must be an array or an object with a channels array."
    );
  }
  const parsed = rows.map((row) => parseChannelConfig(row));
  const ids = new Set<string>();
  for (const channel of parsed) {
    if (ids.has(channel.id)) {
      throw new ChannelError(
        "CHANNEL_CONFIG_INVALID",
        `Duplicate channel id '${channel.id}'.`
      );
    }
    ids.add(channel.id);
  }
  return parsed;
}

export function loadChannelConfigs(filePath: string): ChannelConfig[] {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return parseChannelConfigFile(JSON.parse(raw) as unknown);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return [];
    if (err instanceof ChannelError) throw err;
    throw new ChannelError(
      "CHANNEL_CONFIG_INVALID",
      err instanceof Error ? err.message : "Unable to load channels.json."
    );
  }
}

export function defaultChannelsPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, "channels.json");
}

export function toPublicView(config: ChannelConfig): ChannelPublicView {
  return {
    id: config.id,
    adapter: config.adapter,
    enabled: config.enabled,
    origin: `channel:${config.id}`,
    recipientAllowlist: [...config.recipientAllowlist],
    allowedCapabilities: [...config.allowedCapabilities],
    declaredHosts: [...config.declaredHosts],
    outboundHost: hostFromUrl(config.outboundUrl),
    secretRef: config.secretRef,
    inboundSecretRef: config.inboundSecretRef,
  };
}
