import { PluginError } from "./errors.js";
import { assertPluginPermission } from "./permissions.js";
import type { PluginRecord } from "./registry.js";
import type { PluginToolDescriptor } from "./extensionTypes.js";
import { evaluatePluginVerifyChecks, validateArgsAgainstSchema } from "./verifyChecks.js";

export class PluginToolRegistry {
  private readonly tools = new Map<string, PluginToolDescriptor>();

  list(): PluginToolDescriptor[] {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): PluginToolDescriptor | undefined {
    return this.tools.get(name);
  }

  listForPlugin(pluginId: string): PluginToolDescriptor[] {
    return this.list().filter((tool) => tool.pluginId === pluginId);
  }

  register(record: PluginRecord, tool: PluginToolDescriptor): void {
    if (this.tools.has(tool.name) && this.tools.get(tool.name)?.pluginId !== record.id) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `Plugin tool '${tool.name}' is already registered by another plugin.`
      );
    }
    for (const capability of tool.requiredCapabilities) {
      assertPluginPermission(
        {
          id: record.id,
          requested: record.requestedPermissions,
          granted: record.grantedPermissions,
        },
        { kind: "capability", capability }
      );
    }
    this.tools.set(tool.name, { ...tool, pluginId: record.id });
  }

  unregisterPlugin(pluginId: string): string[] {
    const removed: string[] = [];
    for (const [name, tool] of this.tools) {
      if (tool.pluginId === pluginId) {
        this.tools.delete(name);
        removed.push(name);
      }
    }
    return removed;
  }

  assertExecutable(record: PluginRecord, toolName: string, args: Record<string, unknown>): PluginToolDescriptor {
    const tool = this.tools.get(toolName);
    if (!tool || tool.pluginId !== record.id) {
      throw new PluginError(
        "PLUGIN_TOOL_UNDECLARED",
        `Plugin tool '${toolName}' is not registered for plugin '${record.id}'.`
      );
    }
    for (const capability of tool.requiredCapabilities) {
      assertPluginPermission(
        {
          id: record.id,
          requested: record.requestedPermissions,
          granted: record.grantedPermissions,
        },
        { kind: "capability", capability }
      );
    }
    const schemaCheck = validateArgsAgainstSchema(tool.inputSchema, args);
    if (!schemaCheck.ok) {
      throw new PluginError("PLUGIN_EXTENSION_INVALID", schemaCheck.reason);
    }
    if (tool.verify?.length) {
      const verified = evaluatePluginVerifyChecks(tool.verify, args);
      if (!verified.passed) {
        throw new PluginError(
          "PLUGIN_EXTENSION_INVALID",
          verified.reason ?? `Tool '${toolName}' failed verify checks.`
        );
      }
    }
    return tool;
  }
}
