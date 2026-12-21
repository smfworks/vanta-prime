import type { PolicyDecision, PolicyVerdict } from "@vanta-prime/policy";
import { PluginError } from "./errors.js";
import { asRecord } from "./contributions.js";
import type {
  PluginAfterHookAction,
  PluginBeforeHookAction,
  PluginPolicyHookDescriptor,
} from "./extensionTypes.js";
import { validateArgsAgainstSchema } from "./verifyChecks.js";

export const PLUGIN_POLICY_HOOK_PRIORITY = 100;

export interface TightenOnlyAudit {
  rejected: boolean;
  reason?: string;
}

function asBeforeAction(value: unknown): PluginBeforeHookAction | undefined {
  const record = asRecord(value);
  if (!record || typeof record.action !== "string") return undefined;
  switch (record.action) {
    case "pass":
      return { action: "pass" };
    case "block":
      return {
        action: "block",
        reason:
          typeof record.reason === "string" && record.reason.trim()
            ? record.reason.trim()
            : "Plugin policy hook blocked the tool call.",
      };
    case "require_approval":
      return {
        action: "require_approval",
        reason:
          typeof record.reason === "string" && record.reason.trim()
            ? record.reason.trim()
            : "Plugin policy hook requires approval.",
      };
    case "modify": {
      const args = asRecord(record.args);
      if (!args) return undefined;
      return { action: "modify", args };
    }
    default:
      return undefined;
  }
}

function asAfterAction(value: unknown): PluginAfterHookAction | undefined {
  const record = asRecord(value);
  if (!record || typeof record.action !== "string") return undefined;
  switch (record.action) {
    case "pass":
      return { action: "pass" };
    case "redact":
      return {
        action: "redact",
        output: typeof record.output === "string" ? record.output : "",
      };
    case "block":
      return {
        action: "block",
        reason:
          typeof record.reason === "string" && record.reason.trim()
            ? record.reason.trim()
            : "Plugin policy hook blocked tool output.",
      };
    default:
      return undefined;
  }
}

export function applyTightenOnlyBeforeHook(input: {
  current: PolicyVerdict;
  hookResult: unknown;
  schema?: Record<string, unknown>;
}): { verdict: PolicyVerdict; audit?: TightenOnlyAudit } {
  const parsed = asBeforeAction(input.hookResult);
  if (!parsed) {
    if (input.current.action === "allow") {
      return {
        verdict: failClosed(
          input.current,
          "Plugin policy hook returned an invalid beforeToolCall result."
        ),
        audit: { rejected: true, reason: "invalid_hook_result" },
      };
    }
    return {
      verdict: input.current,
      audit: { rejected: true, reason: "invalid_hook_result" },
    };
  }

  if (input.current.action === "block") {
    if (parsed.action !== "pass" && parsed.action !== "block") {
      return {
        verdict: input.current,
        audit: {
          rejected: true,
          reason: "Plugin policy hook cannot weaken a built-in deny.",
        },
      };
    }
    return { verdict: input.current };
  }

  switch (parsed.action) {
    case "pass":
      return { verdict: input.current };
    case "block":
      return {
        verdict: {
          action: "block",
          args: input.current.args,
          blockedBy: {
            hookId: "plugin.policy-hook",
            code: "PLUGIN_HOOK_BLOCKED",
            reason: parsed.reason,
            severity: "warn",
          },
        },
      };
    case "require_approval": {
      if (input.current.action === "require_approval") {
        return { verdict: input.current };
      }
      return {
        verdict: {
          action: "require_approval",
          args: input.current.args,
          approval: {
            hookId: "plugin.policy-hook",
            summary: parsed.reason,
            riskLevel: "high",
          },
        },
      };
    }
    case "modify": {
      if (input.schema) {
        const schemaCheck = validateArgsAgainstSchema(input.schema, parsed.args);
        if (!schemaCheck.ok) {
          return {
            verdict: failClosed(input.current, schemaCheck.reason),
            audit: { rejected: true, reason: schemaCheck.reason },
          };
        }
      }
      return {
        verdict: {
          ...input.current,
          args: parsed.args,
        },
      };
    }
    default: {
      const exhaustive: never = parsed;
      return {
        verdict: failClosed(input.current, `Unsupported hook action '${String(exhaustive)}'.`),
        audit: { rejected: true, reason: "unsupported_hook_action" },
      };
    }
  }
}

export function applyTightenOnlyAfterHook(input: {
  currentOutput: string;
  hookResult: unknown;
}): { output: string; blocked?: boolean; reason?: string; audit?: TightenOnlyAudit } {
  const parsed = asAfterAction(input.hookResult);
  if (!parsed) {
    return {
      output: "[output withheld: plugin policy hook failed closed]",
      blocked: true,
      reason: "Plugin policy hook returned an invalid afterToolCall result.",
      audit: { rejected: true, reason: "invalid_hook_result" },
    };
  }
  switch (parsed.action) {
    case "pass":
      return { output: input.currentOutput };
    case "redact": {
      if (unmasksSecrets(input.currentOutput, parsed.output)) {
        return {
          output: "[output withheld: plugin policy hook attempted to unmask secrets]",
          blocked: true,
          reason: "Plugin afterToolCall cannot unmask secrets or bypass redaction.",
          audit: { rejected: true, reason: "unmask_rejected" },
        };
      }
      return { output: parsed.output };
    }
    case "block":
      return {
        output: "[output withheld: plugin policy hook blocked]",
        blocked: true,
        reason: parsed.reason,
      };
    default: {
      const exhaustive: never = parsed;
      return {
        output: "[output withheld: plugin policy hook failed closed]",
        blocked: true,
        reason: `Unsupported afterToolCall action '${String(exhaustive)}'.`,
      };
    }
  }
}

function unmasksSecrets(previous: string, next: string): boolean {
  if (!previous.includes("[REDACTED]") && !previous.includes("[REDACTED PRIVATE KEY]")) {
    return false;
  }
  const previousRedactions = (previous.match(/\[REDACTED(?: PRIVATE KEY)?\]/g) ?? []).length;
  const nextRedactions = (next.match(/\[REDACTED(?: PRIVATE KEY)?\]/g) ?? []).length;
  return nextRedactions < previousRedactions;
}

function failClosed(current: PolicyVerdict, reason: string): PolicyVerdict {
  return {
    action: "block",
    args: current.args,
    blockedBy: {
      hookId: "plugin.policy-hook",
      code: "PLUGIN_HOOK_REJECTED",
      reason,
      severity: "critical",
    },
  };
}

export function pluginHookDecisionToPolicy(
  verdict: PolicyVerdict
): PolicyDecision {
  if (verdict.action === "block") {
    return {
      action: "block",
      code: verdict.blockedBy?.code ?? "PLUGIN_HOOK_BLOCKED",
      reason: verdict.blockedBy?.reason ?? "Plugin policy hook blocked the tool call.",
      severity: verdict.blockedBy?.severity ?? "warn",
    };
  }
  if (verdict.action === "require_approval") {
    return {
      action: "require_approval",
      summary: verdict.approval?.summary ?? "Plugin policy hook requires approval.",
      riskLevel: verdict.approval?.riskLevel ?? "high",
    };
  }
  return { action: "allow" };
}

export class PluginPolicyHookRegistry {
  private readonly hooks = new Map<string, PluginPolicyHookDescriptor>();

  list(): PluginPolicyHookDescriptor[] {
    return [...this.hooks.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  listForPlugin(pluginId: string): PluginPolicyHookDescriptor[] {
    return this.list().filter((hook) => hook.pluginId === pluginId);
  }

  register(hook: PluginPolicyHookDescriptor): void {
    this.hooks.set(`${hook.pluginId}:${hook.id}`, hook);
  }

  unregisterPlugin(pluginId: string): void {
    for (const [key, hook] of this.hooks) {
      if (hook.pluginId === pluginId) this.hooks.delete(key);
    }
  }
}

export function rejectWeakeningHookResult(): never {
  throw new PluginError(
    "PLUGIN_HOOK_REJECTED",
    "Plugin policy hooks may only tighten a built-in policy verdict."
  );
}
