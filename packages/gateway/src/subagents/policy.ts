import {
  CAPABILITY_KEYS,
  PolicyEngine,
  effectiveMode,
  parseSettings,
  type CapabilityKey,
  type PolicyEngine as PolicyEngineType,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { isForbiddenSubagentTool } from "@vanta-prime/persistent";

export function enabledParentCapabilities(
  settings: VantaSecuritySettings
): CapabilityKey[] {
  return CAPABILITY_KEYS.filter((key) => effectiveMode(settings, key) !== "deny");
}

export function narrowSettingsToSubset(
  settings: VantaSecuritySettings,
  allowed: readonly string[]
): VantaSecuritySettings {
  const granted = new Set(allowed);
  const capabilities: Record<string, unknown> = {};
  for (const key of CAPABILITY_KEYS) {
    const current = settings.capabilities[key];
    capabilities[key] = {
      enabled: granted.has(key) && current.enabled,
      approval: current.approval,
    };
  }
  return parseSettings(
    {
      ...settings,
      capabilities,
    },
    settings.workspaceRoot
  );
}

export function createSubagentPolicy(
  parent: PolicyEngineType,
  allowedCapabilities: readonly string[],
  allowedTools: readonly string[]
): PolicyEngine {
  const child = new PolicyEngine(
    narrowSettingsToSubset(parent.getSettings(), allowedCapabilities),
    { audit: parent.getAuditLog() }
  );
  const tools = new Set(allowedTools);
  child.registerHook({
    id: "subagent-subset",
    priority: 1,
    async beforeToolCall(ctx) {
      if (isForbiddenSubagentTool(ctx.toolName) || !tools.has(ctx.toolName)) {
        return {
          action: "block",
          code: "SUBAGENT_TOOL_DENIED",
          reason: `Subagent tool '${ctx.toolName}' is outside the granted subset.`,
          severity: "critical",
        };
      }
      return { action: "allow" };
    },
  });
  return child;
}

export function parentToolNames(
  tools: ReadonlyArray<{ name: string; requiredCapability?: string }>,
  parentEnabled: readonly string[]
): string[] {
  const enabled = new Set(parentEnabled);
  return tools
    .filter((tool) => {
      if (!tool.requiredCapability) return true;
      return enabled.has(tool.requiredCapability);
    })
    .map((tool) => tool.name);
}
