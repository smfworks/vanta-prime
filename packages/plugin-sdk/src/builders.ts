import type { CapabilityKey } from "@vanta-prime/policy";
import type {
  PluginProviderDescriptor,
  PluginTriggerDescriptor,
  PluginUiPanelDescriptor,
} from "@vanta-prime/plugins";
import type {
  PluginChannelContractInput,
  PluginPolicyHook,
  PluginProviderInput,
  PluginToolDefinition,
  PluginToolVerifyCheck,
  PluginTriggerInput,
  PluginUiPanelInput,
} from "./types.js";

export function defineTool(definition: PluginToolDefinition): PluginToolDefinition {
  if (!definition.name?.trim()) {
    throw new Error("defineTool requires a non-empty name.");
  }
  if (typeof definition.execute !== "function") {
    throw new Error(`defineTool '${definition.name}' requires an execute function.`);
  }
  return {
    name: definition.name.trim(),
    description: definition.description?.trim() || definition.name.trim(),
    inputSchema: definition.inputSchema ?? { type: "object", properties: {} },
    requiredCapabilities: [...(definition.requiredCapabilities ?? [])] as CapabilityKey[],
    verify: definition.verify ? [...definition.verify] : undefined,
    risk: definition.risk,
    mutating: definition.mutating === true,
    execute: definition.execute,
  };
}

export function definePolicyHook(definition: PluginPolicyHook): PluginPolicyHook {
  if (!definition.id?.trim()) {
    throw new Error("definePolicyHook requires a non-empty id.");
  }
  return {
    id: definition.id.trim(),
    beforeToolCall: definition.beforeToolCall !== false,
    afterToolCall: definition.afterToolCall !== false,
    onBeforeToolCall: definition.onBeforeToolCall,
    onAfterToolCall: definition.onAfterToolCall,
  };
}

export function defineProvider(definition: PluginProviderInput): PluginProviderDescriptor {
  if (!definition.id?.trim()) {
    throw new Error("defineProvider requires a non-empty id.");
  }
  return {
    pluginId: "",
    id: definition.id.trim(),
    kind: definition.kind,
    models: [...(definition.models ?? [])],
    outboundHosts: [...(definition.outboundHosts ?? [])],
    secretRefs: [...(definition.secretRefs ?? [])],
  };
}

export function defineChannelContract(
  definition: PluginChannelContractInput
): PluginChannelContractInput {
  if (!definition.id?.trim()) {
    throw new Error("defineChannelContract requires a non-empty id.");
  }
  return {
    id: definition.id.trim(),
    description: definition.description,
    recipientAllowlist: [...(definition.recipientAllowlist ?? [])],
  };
}

export function defineTrigger(definition: PluginTriggerInput): PluginTriggerDescriptor {
  if (!definition.id?.trim()) {
    throw new Error("defineTrigger requires a non-empty id.");
  }
  if (!definition.schedule && !definition.eventType) {
    throw new Error(`defineTrigger '${definition.id}' requires schedule or eventType.`);
  }
  return {
    pluginId: "",
    id: definition.id.trim(),
    description: definition.description?.trim() || definition.id.trim(),
    schedule: definition.schedule,
    eventType: definition.eventType,
  };
}

export function defineUiPanel(definition: PluginUiPanelInput): PluginUiPanelDescriptor {
  if (!definition.id?.trim()) {
    throw new Error("defineUiPanel requires a non-empty id.");
  }
  if (!definition.entryHtml?.trim()) {
    throw new Error(`defineUiPanel '${definition.id}' requires entryHtml.`);
  }
  return {
    pluginId: "",
    id: definition.id.trim(),
    title: definition.title?.trim() || definition.id.trim(),
    entryHtml: definition.entryHtml.trim(),
    allowedBridgeMethods: [
      ...(definition.allowedBridgeMethods ?? ["panel.ready", "panel.getMetadata"]),
    ],
  };
}

export function verifyCheck(
  check: PluginToolVerifyCheck
): PluginToolVerifyCheck {
  return { ...check };
}
