import type { CapabilityKey } from "@vanta-prime/policy";

export const PLUGIN_PROVIDER_KINDS = ["chat", "embeddings", "media"] as const;
export type PluginProviderKind = (typeof PLUGIN_PROVIDER_KINDS)[number];

export const PLUGIN_VERIFY_ASSERTS = [
  "required",
  "string",
  "number",
  "boolean",
  "maxLength",
  "enum",
  "pattern",
] as const;
export type PluginVerifyAssert = (typeof PLUGIN_VERIFY_ASSERTS)[number];

export interface PluginVerifyCheck {
  name: string;
  field?: string;
  assert: PluginVerifyAssert;
  value?: unknown;
}

export interface PluginToolDescriptor {
  pluginId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  requiredCapabilities: CapabilityKey[];
  verify?: PluginVerifyCheck[];
  risk?: "low" | "medium" | "high";
  mutating?: boolean;
  askOnly: boolean;
}

export interface PluginPolicyHookDescriptor {
  pluginId: string;
  id: string;
  beforeToolCall: boolean;
  afterToolCall: boolean;
}

export type PluginBeforeHookAction =
  | { action: "pass" }
  | { action: "block"; reason: string }
  | { action: "require_approval"; reason: string }
  | { action: "modify"; args: Record<string, unknown> };

export type PluginAfterHookAction =
  | { action: "pass" }
  | { action: "redact"; output: string }
  | { action: "block"; reason: string };

export interface PluginProviderDescriptor {
  pluginId: string;
  id: string;
  kind: PluginProviderKind;
  models: string[];
  outboundHosts: string[];
  secretRefs: string[];
}

export interface PluginChannelDescriptor {
  pluginId: string;
  id: string;
  description?: string;
  recipientAllowlist: string[];
}

export interface PluginTriggerDescriptor {
  pluginId: string;
  id: string;
  description: string;
  schedule?: string;
  eventType?: string;
}

export interface PluginUiPanelDescriptor {
  pluginId: string;
  id: string;
  title: string;
  entryHtml: string;
  allowedBridgeMethods: string[];
}

export interface PluginUiPanelContent extends PluginUiPanelDescriptor {
  html: string;
}

export const PLUGIN_UI_SAFE_BRIDGE_METHODS = [
  "panel.ready",
  "panel.resize",
  "panel.getMetadata",
] as const;

export type PluginHostCall = (
  pluginId: string,
  method: string,
  params?: unknown
) => Promise<unknown>;
