/** Standalone plugin runtime copied into generated plugins so dist/main.js can load without resolving workspace packages. */
export const PLUGIN_SDK_RUNTIME_SOURCE = `function asRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

function toolDescriptor(tool) {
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

export function defineTool(definition) {
  return {
    name: String(definition.name).trim(),
    description: String(definition.description ?? definition.name).trim(),
    inputSchema: definition.inputSchema ?? { type: "object", properties: {} },
    requiredCapabilities: [...(definition.requiredCapabilities ?? [])],
    verify: definition.verify ? [...definition.verify] : undefined,
    risk: definition.risk,
    mutating: definition.mutating === true,
    execute: definition.execute,
  };
}

export function definePolicyHook(definition) {
  return {
    id: String(definition.id).trim(),
    beforeToolCall: definition.beforeToolCall !== false,
    afterToolCall: definition.afterToolCall !== false,
    onBeforeToolCall: definition.onBeforeToolCall,
    onAfterToolCall: definition.onAfterToolCall,
  };
}

export function defineUiPanel(definition) {
  return {
    pluginId: "",
    id: String(definition.id).trim(),
    title: String(definition.title ?? definition.id).trim(),
    entryHtml: String(definition.entryHtml).trim(),
    allowedBridgeMethods: [...(definition.allowedBridgeMethods ?? ["panel.ready", "panel.getMetadata"])],
  };
}

export function definePlugin(definition) {
  const tools = [...(definition.tools ?? [])];
  const policyHooks = [...(definition.policyHooks ?? [])];
  const ui = [...(definition.ui ?? [])];
  let activeContext;

  return {
    tools,
    policyHooks,
    providers: [...(definition.providers ?? [])],
    channels: [...(definition.channels ?? [])],
    triggers: [...(definition.triggers ?? [])],
    ui,
    async activate(context) {
      activeContext = context;
      if (definition.activate) return definition.activate(context);
      return { ok: true };
    },
    async deactivate() {
      activeContext = undefined;
      if (definition.deactivate) return definition.deactivate();
      return { ok: true };
    },
    async health() {
      if (definition.health) return definition.health();
      return { ok: true };
    },
    async call(method, params) {
      const payload = asRecord(params);
      if (method === "tools.list") return tools.map(toolDescriptor);
      if (method === "tools.execute") {
        const tool = tools.find((entry) => entry.name === payload.name);
        if (!tool) throw new Error("Plugin does not implement tool '" + payload.name + "'.");
        const result = await tool.execute(asRecord(payload.args), activeContext);
        if (typeof result === "string") return { output: result };
        if (result && typeof result === "object" && "output" in result) {
          return { output: typeof result.output === "string" ? result.output : JSON.stringify(result.output ?? null) };
        }
        return { output: JSON.stringify(result ?? null) };
      }
      if (method === "policyHooks.list") {
        return policyHooks.map((hook) => ({
          id: hook.id,
          beforeToolCall: hook.beforeToolCall !== false,
          afterToolCall: hook.afterToolCall !== false,
        }));
      }
      if (method === "policyHooks.beforeToolCall") {
        const hook = policyHooks.find((entry) => entry.beforeToolCall !== false) ?? policyHooks[0];
        if (!hook?.onBeforeToolCall) return { action: "pass" };
        return hook.onBeforeToolCall({
          toolName: payload.toolName ?? "",
          args: asRecord(payload.args),
          sessionId: payload.sessionId,
          agentId: payload.agentId,
        });
      }
      if (method === "policyHooks.afterToolCall") {
        const hook = policyHooks.find((entry) => entry.afterToolCall !== false) ?? policyHooks[0];
        if (!hook?.onAfterToolCall) return { action: "pass" };
        return hook.onAfterToolCall({
          toolName: payload.toolName ?? "",
          args: asRecord(payload.args),
          output: typeof payload.output === "string" ? payload.output : "",
          sessionId: payload.sessionId,
          agentId: payload.agentId,
        });
      }
      if (method === "ui.list") {
        return ui.map((panel) => ({
          id: panel.id,
          title: panel.title,
          entryHtml: panel.entryHtml,
          allowedBridgeMethods: panel.allowedBridgeMethods,
        }));
      }
      throw new Error("Plugin does not implement method '" + method + "'.");
    },
  };
}
`;
