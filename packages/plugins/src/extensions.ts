import type { AuditLog } from "@vanta-prime/policy";
import {
  contributionList,
  declaredContributionNames,
  mergeContributionSources,
  parseChannelDescriptor,
  parsePolicyHookDescriptor,
  parseProviderDescriptor,
  parseToolDescriptor,
  parseTriggerDescriptor,
  parseUiPanelDescriptor,
} from "./contributions.js";
import { PluginChannelRegistry } from "./channels.js";
import { PluginError, pluginErrorMessage } from "./errors.js";
import type { PluginHostCall } from "./extensionTypes.js";
import { PluginPolicyHookRegistry } from "./policyHooks.js";
import { PluginProviderRegistry } from "./providers.js";
import type { PluginRecord } from "./registry.js";
import { PluginToolRegistry } from "./tools.js";
import { PluginTriggerRegistry } from "./triggers.js";
import { PluginUiRegistry } from "./ui.js";

export interface PluginExtensionSnapshot {
  tools: ReturnType<PluginToolRegistry["list"]>;
  policyHooks: ReturnType<PluginPolicyHookRegistry["list"]>;
  providers: ReturnType<PluginProviderRegistry["list"]>;
  channels: ReturnType<PluginChannelRegistry["list"]>;
  triggers: ReturnType<PluginTriggerRegistry["list"]>;
  ui: ReturnType<PluginUiRegistry["list"]>;
}

async function optionalHostList(
  call: PluginHostCall,
  pluginId: string,
  method: string
): Promise<unknown> {
  try {
    return await call(pluginId, method, {});
  } catch (err: unknown) {
    const message = pluginErrorMessage(err);
    if (/does not implement method/i.test(message)) return undefined;
    throw err instanceof PluginError
      ? err
      : new PluginError("PLUGIN_HOST_FAILED", message);
  }
}

export class PluginExtensionRegistry {
  readonly tools = new PluginToolRegistry();
  readonly policyHooks = new PluginPolicyHookRegistry();
  readonly providers = new PluginProviderRegistry();
  readonly channels = new PluginChannelRegistry();
  readonly triggers: PluginTriggerRegistry;
  readonly ui = new PluginUiRegistry();

  constructor(audit: Pick<AuditLog, "append">, sessionId = "plugins") {
    this.triggers = new PluginTriggerRegistry(audit, sessionId);
  }

  snapshot(): PluginExtensionSnapshot {
    return {
      tools: this.tools.list(),
      policyHooks: this.policyHooks.list(),
      providers: this.providers.list(),
      channels: this.channels.list(),
      triggers: this.triggers.list(),
      ui: this.ui.list(),
    };
  }

  async activate(record: PluginRecord, call: PluginHostCall): Promise<void> {
    this.deactivate(record.id);
    try {
      await this.registerTools(record, call);
      await this.registerPolicyHooks(record, call);
      await this.registerProviders(record, call);
      await this.registerChannels(record, call);
      await this.registerTriggers(record, call);
      await this.registerUi(record, call);
    } catch (err: unknown) {
      this.deactivate(record.id);
      throw err;
    }
  }

  deactivate(pluginId: string, actor = "plugin-host"): void {
    this.tools.unregisterPlugin(pluginId);
    this.policyHooks.unregisterPlugin(pluginId);
    this.providers.unregisterPlugin(pluginId);
    this.channels.unregisterPlugin(pluginId);
    this.triggers.unregisterPlugin(pluginId, actor);
    this.ui.unregisterPlugin(pluginId);
  }

  private async registerTools(record: PluginRecord, call: PluginHostCall): Promise<void> {
    const declared = declaredContributionNames(record.manifest, "tools");
    if (declared.size === 0) return;
    const hostListed = await optionalHostList(call, record.id, "tools.list");
    const sources = mergeContributionSources(
      contributionList(record.manifest.contributes, "tools"),
      hostListed
    );
    if (sources.length === 0) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `Plugin '${record.id}' declared tools but exposed none.`
      );
    }
    for (const source of sources) {
      const tool = parseToolDescriptor(record.id, source, declared);
      this.tools.register(record, tool);
    }
  }

  private async registerPolicyHooks(
    record: PluginRecord,
    call: PluginHostCall
  ): Promise<void> {
    const declared = declaredContributionNames(record.manifest, "policyHooks");
    if (declared.size === 0) return;
    const hostListed = await optionalHostList(call, record.id, "policyHooks.list");
    const sources = mergeContributionSources(
      contributionList(record.manifest.contributes, "policyHooks"),
      hostListed
    );
    for (const source of sources) {
      this.policyHooks.register(parsePolicyHookDescriptor(record.id, source, declared));
    }
  }

  private async registerProviders(
    record: PluginRecord,
    call: PluginHostCall
  ): Promise<void> {
    const declared = declaredContributionNames(record.manifest, "providers");
    if (declared.size === 0) return;
    const hostListed = await optionalHostList(call, record.id, "providers.list");
    const sources = mergeContributionSources(
      contributionList(record.manifest.contributes, "providers"),
      hostListed
    );
    for (const source of sources) {
      this.providers.register(
        record,
        parseProviderDescriptor(record.id, source, declared)
      );
    }
  }

  private async registerChannels(
    record: PluginRecord,
    call: PluginHostCall
  ): Promise<void> {
    const declared = declaredContributionNames(record.manifest, "channels");
    if (declared.size === 0) return;
    const hostListed = await optionalHostList(call, record.id, "channels.list");
    const sources = mergeContributionSources(
      contributionList(record.manifest.contributes, "channels"),
      hostListed
    );
    for (const source of sources) {
      this.channels.register(
        record,
        parseChannelDescriptor(record.id, source, declared)
      );
    }
  }

  private async registerTriggers(
    record: PluginRecord,
    call: PluginHostCall
  ): Promise<void> {
    const declared = declaredContributionNames(record.manifest, "triggers");
    if (declared.size === 0) return;
    const hostListed = await optionalHostList(call, record.id, "triggers.list");
    const sources = mergeContributionSources(
      contributionList(record.manifest.contributes, "triggers"),
      hostListed
    );
    for (const source of sources) {
      this.triggers.register(
        record,
        parseTriggerDescriptor(record.id, source, declared)
      );
    }
  }

  private async registerUi(record: PluginRecord, call: PluginHostCall): Promise<void> {
    const declared = declaredContributionNames(record.manifest, "ui");
    if (declared.size === 0) return;
    const hostListed = await optionalHostList(call, record.id, "ui.list");
    const sources = mergeContributionSources(
      contributionList(record.manifest.contributes, "ui"),
      hostListed
    );
    for (const source of sources) {
      this.ui.register(record, parseUiPanelDescriptor(record.id, source, declared));
    }
  }
}
