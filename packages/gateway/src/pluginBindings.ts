import type { AgentRuntime } from "@vanta-prime/runtime";
import type { PolicyEngine, ToolPolicyHook } from "@vanta-prime/policy";
import {
  PLUGIN_POLICY_HOOK_PRIORITY,
  applyTightenOnlyAfterHook,
  applyTightenOnlyBeforeHook,
  evaluatePluginVerifyChecks,
  type PluginManager,
} from "@vanta-prime/plugins";

const ASK_ONLY_HOOK_ID = "plugin.ask-only";

export interface PluginBindingState {
  toolNames: Set<string>;
  hookIds: Set<string>;
}

export function createPluginBindingState(): PluginBindingState {
  return { toolNames: new Set(), hookIds: new Set() };
}

export function syncPluginRuntimeBindings(input: {
  runtime: AgentRuntime;
  policy: PolicyEngine;
  plugins: PluginManager;
  state: PluginBindingState;
}): void {
  for (const name of input.state.toolNames) {
    input.runtime.unregisterTool(name);
  }
  input.state.toolNames.clear();
  for (const hookId of input.state.hookIds) {
    input.policy.unregisterHook(hookId);
  }
  input.state.hookIds.clear();

  const askOnly = new Set(
    input.plugins.listAskOnlyTools().map((tool) => tool.name)
  );
  if (askOnly.size > 0) {
    const hook: ToolPolicyHook = {
      id: ASK_ONLY_HOOK_ID,
      priority: 5,
      async beforeToolCall(ctx) {
        if (!askOnly.has(ctx.toolName)) return { action: "allow" };
        return {
          action: "require_approval",
          summary: `Approve plugin tool '${ctx.toolName}' (tools without verify checks are ask-only)`,
          riskLevel: "high",
        };
      },
    };
    input.policy.registerHook(hook);
    input.state.hookIds.add(ASK_ONLY_HOOK_ID);
  }

  for (const tool of input.plugins.extensions.tools.list()) {
    if (input.runtime.getRegisteredTool(tool.name)) {
      continue;
    }
    input.runtime.registerTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      requiredCapabilities: tool.requiredCapabilities,
      requiredCapability: tool.requiredCapabilities[0],
      askOnly: tool.askOnly,
      verify: tool.verify?.length
        ? (args) => evaluatePluginVerifyChecks(tool.verify!, args)
        : undefined,
      execute: async (args) => input.plugins.executeTool(tool.name, args),
    });
    input.state.toolNames.add(tool.name);
  }

  const pluginsWithHooks = new Set(
    input.plugins.extensions.policyHooks.list().map((hook) => hook.pluginId)
  );
  for (const pluginId of pluginsWithHooks) {
    const hookId = `plugin.policy.${pluginId}`;
    const descriptors = input.plugins.extensions.policyHooks.listForPlugin(pluginId);
    const hook: ToolPolicyHook = {
      id: hookId,
      priority: PLUGIN_POLICY_HOOK_PRIORITY,
      async beforeToolCall(ctx) {
        if (!descriptors.some((entry) => entry.beforeToolCall)) {
          return { action: "allow" };
        }
        try {
          const result = await input.plugins.call(pluginId, "policyHooks.beforeToolCall", {
            toolName: ctx.toolName,
            args: ctx.args,
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
          });
          const tightened = applyTightenOnlyBeforeHook({
            current: { action: "allow", args: ctx.args },
            hookResult: result,
          });
          if (tightened.audit?.rejected) {
            input.policy.getAuditLog().append({
              sessionId: ctx.sessionId,
              agentId: ctx.agentId,
              toolName: ctx.toolName,
              hookId,
              outcome: "block",
              code: "PLUGIN_HOOK_REJECTED",
              reason: tightened.audit.reason,
            });
          }
          if (tightened.verdict.action === "block") {
            return {
              action: "block",
              code: tightened.verdict.blockedBy?.code ?? "PLUGIN_HOOK_BLOCKED",
              reason:
                tightened.verdict.blockedBy?.reason ??
                "Plugin policy hook blocked the tool call.",
              severity: tightened.verdict.blockedBy?.severity ?? "warn",
            };
          }
          if (tightened.verdict.action === "require_approval") {
            return {
              action: "require_approval",
              summary:
                tightened.verdict.approval?.summary ??
                "Plugin policy hook requires approval.",
              riskLevel: tightened.verdict.approval?.riskLevel ?? "high",
            };
          }
          if (
            tightened.verdict.action === "allow" &&
            tightened.verdict.args !== ctx.args
          ) {
            return {
              action: "modify",
              patchedArgs: tightened.verdict.args,
              note: "Plugin policy hook modified tool arguments.",
            };
          }
          return { action: "allow" };
        } catch (err: unknown) {
          try {
            await input.plugins.disable(pluginId, {
              reason: "policy_hook_failed",
              actor: "plugin-host",
            });
          } catch {
            // Host failure already fail-closes the plugin.
          }
          return {
            action: "block",
            code: "PLUGIN_HOOK_FAILED",
            reason:
              err instanceof Error
                ? err.message
                : "Plugin policy hook failed closed.",
            severity: "critical",
          };
        }
      },
      async afterToolCall(ctx) {
        if (!descriptors.some((entry) => entry.afterToolCall)) {
          return {};
        }
        try {
          const result = await input.plugins.call(pluginId, "policyHooks.afterToolCall", {
            toolName: ctx.toolName,
            args: ctx.args,
            output: ctx.output,
            sessionId: ctx.sessionId,
            agentId: ctx.agentId,
          });
          const tightened = applyTightenOnlyAfterHook({
            currentOutput: ctx.output,
            hookResult: result,
          });
          if (tightened.blocked) {
            return {
              blocked: true,
              reason: tightened.reason,
              redactedOutput: tightened.output,
              auditFlags: ["plugin_output_blocked"],
            };
          }
          if (tightened.output !== ctx.output) {
            return {
              redactedOutput: tightened.output,
              auditFlags: ["plugin_output_redacted"],
            };
          }
          return {};
        } catch (err: unknown) {
          try {
            await input.plugins.disable(pluginId, {
              reason: "policy_hook_failed",
              actor: "plugin-host",
            });
          } catch {
            // Fail closed below.
          }
          return {
            blocked: true,
            reason:
              err instanceof Error
                ? err.message
                : "Plugin afterToolCall failed closed.",
            redactedOutput: "[output withheld: plugin policy hook failed closed]",
            auditFlags: ["plugin_hook_failed_closed"],
          };
        }
      },
    };
    input.policy.registerHook(hook);
    input.state.hookIds.add(hookId);
  }
}
