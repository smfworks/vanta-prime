import type {
  PluginAfterHookAction,
  PluginBeforeHookAction,
} from "@vanta-prime/plugins";
import type {
  PluginChannelContractInput,
  PluginContext,
  PluginDefinition,
  PluginHealthResult,
  PluginModuleExport,
  PluginPolicyHook,
  PluginToolDefinition,
} from "./types.js";

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function toolDescriptor(tool: PluginToolDefinition): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
    requiredCapabilities: tool.requiredCapabilities ?? [],
    verify: tool.verify,
    risk: tool.risk,
    mutating: tool.mutating === true,
  };
}

function hookDescriptor(hook: PluginPolicyHook): Record<string, unknown> {
  return {
    id: hook.id,
    beforeToolCall: hook.beforeToolCall !== false,
    afterToolCall: hook.afterToolCall !== false,
  };
}

function channelDescriptor(
  channel: PluginChannelContractInput
): PluginChannelContractInput {
  return {
    id: channel.id,
    description: channel.description,
    recipientAllowlist: channel.recipientAllowlist ?? [],
  };
}

function normalizeOutput(result: unknown): { output: string } {
  if (typeof result === "string") return { output: result };
  if (result && typeof result === "object" && "output" in result) {
    const output = (result as { output: unknown }).output;
    return {
      output: typeof output === "string" ? output : JSON.stringify(output ?? null),
    };
  }
  return { output: JSON.stringify(result ?? null) };
}

/**
 * Build a plugin module export that both ProcessPluginHost and
 * InProcessPluginHost can load. The returned object exposes lifecycle
 * methods plus a `call` dispatcher for tools, hooks, and other contributions.
 */
export function definePlugin(definition: PluginDefinition): PluginModuleExport {
  const tools = [...(definition.tools ?? [])];
  const policyHooks = [...(definition.policyHooks ?? [])];
  const providers = [...(definition.providers ?? [])];
  const channels = (definition.channels ?? []).map((channel) =>
    channelDescriptor({
      id: channel.id,
      description: "description" in channel ? channel.description : undefined,
      recipientAllowlist:
        "recipientAllowlist" in channel ? channel.recipientAllowlist : [],
    })
  );
  const triggers = [...(definition.triggers ?? [])];
  const ui = [...(definition.ui ?? [])];
  let activeContext: PluginContext | undefined;

  const plugin: PluginModuleExport = {
    tools,
    policyHooks,
    providers,
    channels,
    triggers,
    ui,
    async activate(context: PluginContext) {
      activeContext = context;
      if (definition.activate) return definition.activate(context);
      return { ok: true };
    },
    async deactivate() {
      activeContext = undefined;
      if (definition.deactivate) return definition.deactivate();
      return { ok: true };
    },
    async health(): Promise<PluginHealthResult> {
      if (definition.health) return definition.health();
      return { ok: true };
    },
    async call(method: string, params?: unknown): Promise<unknown> {
      const payload = asRecord(params);
      switch (method) {
        case "tools.list":
          return tools.map(toolDescriptor);
        case "tools.execute": {
          const name = typeof payload.name === "string" ? payload.name : "";
          const tool = tools.find((entry) => entry.name === name);
          if (!tool) {
            throw new Error(`Plugin does not implement tool '${name}'.`);
          }
          const args = asRecord(payload.args);
          return normalizeOutput(await tool.execute(args, activeContext));
        }
        case "policyHooks.list":
          return policyHooks.map(hookDescriptor);
        case "policyHooks.beforeToolCall": {
          const hook =
            policyHooks.find((entry) => entry.beforeToolCall !== false) ??
            policyHooks[0];
          if (!hook?.onBeforeToolCall) return { action: "pass" } satisfies PluginBeforeHookAction;
          return hook.onBeforeToolCall({
            toolName: typeof payload.toolName === "string" ? payload.toolName : "",
            args: asRecord(payload.args),
            sessionId:
              typeof payload.sessionId === "string" ? payload.sessionId : undefined,
            agentId: typeof payload.agentId === "string" ? payload.agentId : undefined,
          });
        }
        case "policyHooks.afterToolCall": {
          const hook =
            policyHooks.find((entry) => entry.afterToolCall !== false) ??
            policyHooks[0];
          if (!hook?.onAfterToolCall) return { action: "pass" } satisfies PluginAfterHookAction;
          return hook.onAfterToolCall({
            toolName: typeof payload.toolName === "string" ? payload.toolName : "",
            args: asRecord(payload.args),
            output: typeof payload.output === "string" ? payload.output : "",
            sessionId:
              typeof payload.sessionId === "string" ? payload.sessionId : undefined,
            agentId: typeof payload.agentId === "string" ? payload.agentId : undefined,
          });
        }
        case "providers.list":
          return providers.map((provider) => ({
            id: provider.id,
            kind: provider.kind,
            models: provider.models,
            outboundHosts: provider.outboundHosts,
            secretRefs: provider.secretRefs,
          }));
        case "channels.list":
          return channels;
        case "triggers.list":
          return triggers.map((trigger) => ({
            id: trigger.id,
            description: trigger.description,
            schedule: trigger.schedule,
            eventType: trigger.eventType,
          }));
        case "ui.list":
          return ui.map((panel) => ({
            id: panel.id,
            title: panel.title,
            entryHtml: panel.entryHtml,
            allowedBridgeMethods: panel.allowedBridgeMethods,
          }));
        default:
          throw new Error(`Plugin does not implement method '${method}'.`);
      }
    },
  };

  return plugin;
}
