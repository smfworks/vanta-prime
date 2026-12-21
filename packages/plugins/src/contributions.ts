import { CAPABILITY_KEYS, type CapabilityKey } from "@vanta-prime/policy";
import { PluginError } from "./errors.js";
import type { PluginContributes, PluginManifest } from "./manifest.js";
import {
  PLUGIN_PROVIDER_KINDS,
  PLUGIN_VERIFY_ASSERTS,
  type PluginChannelDescriptor,
  type PluginPolicyHookDescriptor,
  type PluginProviderDescriptor,
  type PluginProviderKind,
  type PluginToolDescriptor,
  type PluginTriggerDescriptor,
  type PluginUiPanelDescriptor,
  type PluginVerifyAssert,
  type PluginVerifyCheck,
} from "./extensionTypes.js";

export type ContributionRef = string | Record<string, unknown>;

export function contributionList(
  contributes: PluginContributes | undefined,
  key: keyof PluginContributes
): ContributionRef[] {
  const value = contributes?.[key];
  return Array.isArray(value) ? (value as ContributionRef[]) : [];
}

export function contributionName(entry: ContributionRef): string | undefined {
  if (typeof entry === "string" && entry.trim()) return entry.trim();
  if (!entry || typeof entry !== "object") return undefined;
  if (typeof entry.name === "string" && entry.name.trim()) return entry.name.trim();
  if (typeof entry.id === "string" && entry.id.trim()) return entry.id.trim();
  return undefined;
}

export function declaredContributionNames(
  manifest: PluginManifest,
  key: keyof PluginContributes
): Set<string> {
  const names = new Set<string>();
  for (const entry of contributionList(manifest.contributes, key)) {
    const name = contributionName(entry);
    if (name) names.add(name);
  }
  return names;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function isCapabilityKey(value: string): value is CapabilityKey {
  return (CAPABILITY_KEYS as readonly string[]).includes(value);
}

export function parseVerifyChecks(value: unknown): PluginVerifyCheck[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      "Tool verify declarations must be an array of property checks."
    );
  }
  if (value.length === 0) return undefined;
  return value.map((entry, index) => {
    const record = asRecord(entry);
    if (!record) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `Tool verify check at index ${index} must be an object.`
      );
    }
    const name =
      typeof record.name === "string" && record.name.trim()
        ? record.name.trim()
        : `check-${index + 1}`;
    const assertValue = record.assert;
    if (
      typeof assertValue !== "string" ||
      !(PLUGIN_VERIFY_ASSERTS as readonly string[]).includes(assertValue)
    ) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `Tool verify check '${name}' has an unsupported assert.`
      );
    }
    const field =
      typeof record.field === "string" && record.field.trim()
        ? record.field.trim()
        : undefined;
    return {
      name,
      field,
      assert: assertValue as PluginVerifyAssert,
      value: record.value,
    };
  });
}

export function hasVerifyDeclarations(
  checks: PluginVerifyCheck[] | undefined
): boolean {
  return Array.isArray(checks) && checks.length > 0;
}

export function parseToolDescriptor(
  pluginId: string,
  raw: unknown,
  declaredNames: Set<string>
): PluginToolDescriptor {
  const record = typeof raw === "string" ? { name: raw } : asRecord(raw);
  if (!record) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' returned an invalid tool descriptor.`
    );
  }
  const name =
    (typeof record.name === "string" && record.name.trim()) ||
    (typeof record.id === "string" && record.id.trim()) ||
    "";
  if (!name) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' tool descriptor is missing a name.`
    );
  }
  if (!declaredNames.has(name)) {
    throw new PluginError(
      "PLUGIN_TOOL_UNDECLARED",
      `Plugin '${pluginId}' tool '${name}' is not declared in manifest.contributes.tools.`
    );
  }
  const requiredCapabilities = asStringArray(
    record.requiredCapabilities ?? record.requiredCapability
  );
  if (
    typeof record.requiredCapability === "string" &&
    record.requiredCapability.trim() &&
    !requiredCapabilities.includes(record.requiredCapability.trim())
  ) {
    requiredCapabilities.push(record.requiredCapability.trim());
  }
  for (const capability of requiredCapabilities) {
    if (!isCapabilityKey(capability)) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `Plugin '${pluginId}' tool '${name}' requires unknown capability '${capability}'.`
      );
    }
  }
  const inputSchema =
    asRecord(record.inputSchema) ??
    asRecord(record.parameters) ?? { type: "object", properties: {} };
  const verify = parseVerifyChecks(record.verify);
  const risk =
    record.risk === "low" || record.risk === "medium" || record.risk === "high"
      ? record.risk
      : undefined;
  return {
    pluginId,
    name,
    description:
      typeof record.description === "string" && record.description.trim()
        ? record.description.trim()
        : name,
    inputSchema,
    requiredCapabilities: requiredCapabilities as CapabilityKey[],
    verify,
    risk,
    mutating: record.mutating === true,
    askOnly: !hasVerifyDeclarations(verify),
  };
}

export function parsePolicyHookDescriptor(
  pluginId: string,
  raw: unknown,
  declaredNames: Set<string>
): PluginPolicyHookDescriptor {
  const record = typeof raw === "string" ? { id: raw } : asRecord(raw);
  if (!record) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' returned an invalid policy hook descriptor.`
    );
  }
  const id =
    (typeof record.id === "string" && record.id.trim()) ||
    (typeof record.name === "string" && record.name.trim()) ||
    "";
  if (!id) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' policy hook is missing an id.`
    );
  }
  if (declaredNames.size > 0 && !declaredNames.has(id)) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' policy hook '${id}' is not declared in manifest.contributes.policyHooks.`
    );
  }
  return {
    pluginId,
    id,
    beforeToolCall: record.beforeToolCall !== false,
    afterToolCall: record.afterToolCall !== false,
  };
}

export function parseProviderDescriptor(
  pluginId: string,
  raw: unknown,
  declaredNames: Set<string>
): PluginProviderDescriptor {
  const record = typeof raw === "string" ? { id: raw } : asRecord(raw);
  if (!record) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' returned an invalid provider descriptor.`
    );
  }
  const id =
    (typeof record.id === "string" && record.id.trim()) ||
    (typeof record.name === "string" && record.name.trim()) ||
    "";
  if (!id) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' provider descriptor is missing an id.`
    );
  }
  if (declaredNames.size > 0 && !declaredNames.has(id)) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' provider '${id}' is not declared in manifest.contributes.providers.`
    );
  }
  const kind = record.kind;
  if (
    typeof kind !== "string" ||
    !(PLUGIN_PROVIDER_KINDS as readonly string[]).includes(kind)
  ) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' provider '${id}' must declare kind chat, embeddings, or media.`
    );
  }
  const secretRefs = asStringArray(record.secretRefs);
  for (const secret of secretRefs) {
    if (secret.includes("=") || /\s/.test(secret)) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `Plugin '${pluginId}' provider '${id}' secretRefs must be names only, never values.`
      );
    }
  }
  return {
    pluginId,
    id,
    kind: kind as PluginProviderKind,
    models: asStringArray(record.models),
    outboundHosts: asStringArray(record.outboundHosts),
    secretRefs,
  };
}

export function parseChannelDescriptor(
  pluginId: string,
  raw: unknown,
  declaredNames: Set<string>
): PluginChannelDescriptor {
  const record = typeof raw === "string" ? { id: raw } : asRecord(raw);
  if (!record) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' returned an invalid channel descriptor.`
    );
  }
  const id =
    (typeof record.id === "string" && record.id.trim()) ||
    (typeof record.name === "string" && record.name.trim()) ||
    "";
  if (!id) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' channel descriptor is missing an id.`
    );
  }
  if (declaredNames.size > 0 && !declaredNames.has(id)) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' channel '${id}' is not declared in manifest.contributes.channels.`
    );
  }
  return {
    pluginId,
    id,
    description:
      typeof record.description === "string" ? record.description : undefined,
    recipientAllowlist: asStringArray(
      record.recipientAllowlist ?? record.allowlist
    ),
  };
}

export function parseTriggerDescriptor(
  pluginId: string,
  raw: unknown,
  declaredNames: Set<string>
): PluginTriggerDescriptor {
  const record = typeof raw === "string" ? { id: raw } : asRecord(raw);
  if (!record) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' returned an invalid trigger descriptor.`
    );
  }
  const id =
    (typeof record.id === "string" && record.id.trim()) ||
    (typeof record.name === "string" && record.name.trim()) ||
    "";
  if (!id) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' trigger descriptor is missing an id.`
    );
  }
  if (declaredNames.size > 0 && !declaredNames.has(id)) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' trigger '${id}' is not declared in manifest.contributes.triggers.`
    );
  }
  const schedule =
    typeof record.schedule === "string" && record.schedule.trim()
      ? record.schedule.trim()
      : undefined;
  const eventType =
    typeof record.eventType === "string" && record.eventType.trim()
      ? record.eventType.trim()
      : undefined;
  if (!schedule && !eventType) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' trigger '${id}' must declare schedule or eventType.`
    );
  }
  return {
    pluginId,
    id,
    description:
      typeof record.description === "string" && record.description.trim()
        ? record.description.trim()
        : id,
    schedule,
    eventType,
  };
}

export function parseUiPanelDescriptor(
  pluginId: string,
  raw: unknown,
  declaredNames: Set<string>
): PluginUiPanelDescriptor {
  const record = typeof raw === "string" ? { id: raw } : asRecord(raw);
  if (!record) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' returned an invalid UI panel descriptor.`
    );
  }
  const id =
    (typeof record.id === "string" && record.id.trim()) ||
    (typeof record.name === "string" && record.name.trim()) ||
    "";
  if (!id) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' UI panel descriptor is missing an id.`
    );
  }
  if (declaredNames.size > 0 && !declaredNames.has(id)) {
    throw new PluginError(
      "PLUGIN_EXTENSION_INVALID",
      `Plugin '${pluginId}' UI panel '${id}' is not declared in manifest.contributes.ui.`
    );
  }
  const entryHtml =
    typeof record.entryHtml === "string" && record.entryHtml.trim()
      ? record.entryHtml.trim()
      : "";
  if (!entryHtml) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      `Plugin '${pluginId}' UI panel '${id}' must declare entryHtml inside the plugin directory.`
    );
  }
  return {
    pluginId,
    id,
    title:
      typeof record.title === "string" && record.title.trim()
        ? record.title.trim()
        : id,
    entryHtml,
    allowedBridgeMethods: asStringArray(record.allowedBridgeMethods),
  };
}

export function mergeContributionSources(
  manifestEntries: ContributionRef[],
  hostEntries: unknown
): unknown[] {
  if (Array.isArray(hostEntries) && hostEntries.length > 0) return hostEntries;
  const hostRecord = asRecord(hostEntries);
  if (hostRecord && Array.isArray(hostRecord.items)) return hostRecord.items;
  if (hostRecord && Array.isArray(hostRecord.tools)) return hostRecord.tools;
  if (hostRecord && Array.isArray(hostRecord.providers)) return hostRecord.providers;
  if (hostRecord && Array.isArray(hostRecord.channels)) return hostRecord.channels;
  if (hostRecord && Array.isArray(hostRecord.triggers)) return hostRecord.triggers;
  if (hostRecord && Array.isArray(hostRecord.panels)) return hostRecord.panels;
  if (hostRecord && Array.isArray(hostRecord.hooks)) return hostRecord.hooks;
  return manifestEntries;
}
