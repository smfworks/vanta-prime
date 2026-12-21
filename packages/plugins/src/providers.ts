import { PluginError } from "./errors.js";
import { assertPluginPermission } from "./permissions.js";
import type { PluginRecord } from "./registry.js";
import type { PluginProviderDescriptor } from "./extensionTypes.js";

export class PluginProviderRegistry {
  private readonly providers = new Map<string, PluginProviderDescriptor>();

  list(): PluginProviderDescriptor[] {
    return [...this.providers.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): PluginProviderDescriptor | undefined {
    return this.providers.get(id);
  }

  listForPlugin(pluginId: string): PluginProviderDescriptor[] {
    return this.list().filter((provider) => provider.pluginId === pluginId);
  }

  register(record: PluginRecord, provider: PluginProviderDescriptor): void {
    const state = {
      id: record.id,
      requested: record.requestedPermissions,
      granted: record.grantedPermissions,
    };
    for (const host of provider.outboundHosts) {
      assertPluginPermission(state, { kind: "network", host });
    }
    for (const secret of provider.secretRefs) {
      if (secret.includes("=") || /\s/.test(secret)) {
        throw new PluginError(
          "PLUGIN_EXTENSION_INVALID",
          `Provider '${provider.id}' secretRefs must be names only.`
        );
      }
      assertPluginPermission(state, { kind: "secret", name: secret });
    }
    this.providers.set(`${record.id}:${provider.id}`, {
      ...provider,
      pluginId: record.id,
    });
  }

  unregisterPlugin(pluginId: string): void {
    for (const [key, provider] of this.providers) {
      if (provider.pluginId === pluginId) this.providers.delete(key);
    }
  }
}
