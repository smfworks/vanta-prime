import type { AuditLog } from "@vanta-prime/policy";
import { assertPluginPermission } from "./permissions.js";
import type { PluginRecord } from "./registry.js";
import type { PluginTriggerDescriptor } from "./extensionTypes.js";

export class PluginTriggerRegistry {
  private readonly triggers = new Map<string, PluginTriggerDescriptor>();

  constructor(
    private readonly audit: Pick<AuditLog, "append">,
    private readonly sessionId = "plugins"
  ) {}

  list(): PluginTriggerDescriptor[] {
    return [...this.triggers.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  listForPlugin(pluginId: string): PluginTriggerDescriptor[] {
    return this.list().filter((trigger) => trigger.pluginId === pluginId);
  }

  register(record: PluginRecord, trigger: PluginTriggerDescriptor, actor = "plugin-host"): void {
    assertPluginPermission(
      {
        id: record.id,
        requested: record.requestedPermissions,
        granted: record.grantedPermissions,
      },
      { kind: "capability", capability: "scheduler.cronWrite" }
    );
    const stored = { ...trigger, pluginId: record.id };
    this.triggers.set(`${record.id}:${trigger.id}`, stored);
    this.audit.append({
      sessionId: this.sessionId,
      agentId: actor,
      toolName: "plugins.triggers.register",
      hookId: "plugins",
      outcome: "allow",
      code: "PLUGIN_TRIGGER_REGISTERED",
      reason: JSON.stringify({
        pluginId: record.id,
        triggerId: trigger.id,
        schedule: trigger.schedule,
        eventType: trigger.eventType,
      }),
    });
  }

  unregisterPlugin(pluginId: string, actor = "plugin-host"): void {
    for (const [key, trigger] of this.triggers) {
      if (trigger.pluginId !== pluginId) continue;
      this.triggers.delete(key);
      this.audit.append({
        sessionId: this.sessionId,
        agentId: actor,
        toolName: "plugins.triggers.unregister",
        hookId: "plugins",
        outcome: "allow",
        code: "PLUGIN_TRIGGER_UNREGISTERED",
        reason: JSON.stringify({ pluginId, triggerId: trigger.id }),
      });
    }
  }
}
