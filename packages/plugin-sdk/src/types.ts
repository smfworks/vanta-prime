import type { CapabilityKey } from "@vanta-prime/policy";
import type {
  ChannelAdapterContract,
  PluginAfterHookAction,
  PluginBeforeHookAction,
  PluginHealth,
  PluginProviderDescriptor,
  PluginTriggerDescriptor,
  PluginUiPanelDescriptor,
  PluginVerifyCheck,
} from "@vanta-prime/plugins";
import type {
  PluginActivateContext,
  PluginManifest,
  PluginPermissions,
} from "@vanta-prime/plugins";

export type {
  ChannelAdapterContract,
  PluginManifest,
  PluginPermissions,
  PluginProviderDescriptor,
  PluginTriggerDescriptor,
  PluginUiPanelDescriptor,
};

/** Author-facing alias for a plugin tool property check. */
export type PluginToolVerifyCheck = PluginVerifyCheck;

/** Author-facing alias for plugin activation context. */
export type PluginContext = PluginActivateContext;

/** Author-facing alias for plugin health results. */
export type PluginHealthResult = PluginHealth;

export interface PluginToolDefinition {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  requiredCapabilities?: CapabilityKey[];
  verify?: PluginToolVerifyCheck[];
  risk?: "low" | "medium" | "high";
  mutating?: boolean;
  execute: (
    args: Record<string, unknown>,
    context: PluginContext | undefined
  ) => unknown | Promise<unknown>;
}

export interface PluginPolicyHook {
  id: string;
  beforeToolCall?: boolean;
  afterToolCall?: boolean;
  onBeforeToolCall?: (ctx: {
    toolName: string;
    args: Record<string, unknown>;
    sessionId?: string;
    agentId?: string;
  }) => PluginBeforeHookAction | Promise<PluginBeforeHookAction>;
  onAfterToolCall?: (ctx: {
    toolName: string;
    args: Record<string, unknown>;
    output: string;
    sessionId?: string;
    agentId?: string;
  }) => PluginAfterHookAction | Promise<PluginAfterHookAction>;
}

export interface PluginChannelContractInput {
  id: string;
  description?: string;
  recipientAllowlist?: string[];
}

export interface PluginProviderInput {
  id: string;
  kind: PluginProviderDescriptor["kind"];
  models?: string[];
  outboundHosts?: string[];
  secretRefs?: string[];
}

export interface PluginTriggerInput {
  id: string;
  description?: string;
  schedule?: string;
  eventType?: string;
}

export interface PluginUiPanelInput {
  id: string;
  title?: string;
  entryHtml: string;
  allowedBridgeMethods?: string[];
}

export interface PluginDefinition {
  activate?: (context: PluginContext) => unknown | Promise<unknown>;
  deactivate?: () => unknown | Promise<unknown>;
  health?: () => PluginHealthResult | Promise<PluginHealthResult>;
  tools?: PluginToolDefinition[];
  policyHooks?: PluginPolicyHook[];
  providers?: PluginProviderDescriptor[];
  channels?: Array<PluginChannelContractInput | ChannelAdapterContract>;
  triggers?: PluginTriggerDescriptor[];
  ui?: PluginUiPanelDescriptor[];
}

export interface PluginModuleExport {
  activate: (context: PluginContext) => Promise<unknown>;
  deactivate: () => Promise<unknown>;
  health: () => Promise<PluginHealthResult>;
  tools: PluginToolDefinition[];
  policyHooks: PluginPolicyHook[];
  providers: PluginProviderDescriptor[];
  channels: PluginChannelContractInput[];
  triggers: PluginTriggerDescriptor[];
  ui: PluginUiPanelDescriptor[];
  call: (method: string, params?: unknown) => Promise<unknown>;
}
