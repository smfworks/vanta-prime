import { PluginError, pluginErrorMessage } from "./errors.js";
import { resolveConfinedEntry } from "./manifest.js";
import type { PluginRecord } from "./registry.js";
import { createInProcessHost, InProcessPluginHost } from "./inProcessHost.js";
import {
  pluginRuntimeDir,
  ProcessPluginHost,
} from "./processHost.js";
import type {
  PluginActivateContext,
  PluginHealth,
  PluginHost,
  PluginHostOptions,
} from "./hostTypes.js";
import { VANTA_PLUGIN_API_VERSION } from "./semver.js";
import { scrubHostError } from "./stderrBuffer.js";

export interface PluginHostSupervisorOptions extends PluginHostOptions {
  stateDir: string;
  onHostFailed?: (pluginId: string, reason: string) => void | Promise<void>;
}

export interface PluginHealthReport {
  id: string;
  ok: boolean;
  running: boolean;
  health?: PluginHealth;
  error?: string;
}

export class PluginHostSupervisor {
  private readonly hosts = new Map<string, PluginHost>();
  private readonly stateDir: string;
  private readonly options: PluginHostOptions;
  private readonly onHostFailed?: PluginHostSupervisorOptions["onHostFailed"];
  private closed = false;

  constructor(options: PluginHostSupervisorOptions) {
    this.stateDir = options.stateDir;
    this.options = options;
    this.onHostFailed = options.onHostFailed;
  }

  get(pluginId: string): PluginHost | undefined {
    return this.hosts.get(pluginId);
  }

  isRunning(pluginId: string): boolean {
    return this.hosts.get(pluginId)?.isRunning() === true;
  }

  async start(record: PluginRecord): Promise<PluginHost> {
    if (this.closed) {
      throw new PluginError(
        "PLUGIN_INVALID_STATE",
        "Plugin host supervisor is shut down."
      );
    }
    await this.stop(record.id);
    const host = this.createHost(record);
    this.hosts.set(record.id, host);
    const context: PluginActivateContext = {
      pluginId: record.id,
      pluginDir: record.installPath,
      apiVersion: VANTA_PLUGIN_API_VERSION,
      grantedPermissions: record.grantedPermissions,
    };
    try {
      await host.start(context);
      return host;
    } catch (err: unknown) {
      this.hosts.delete(record.id);
      try {
        await host.stop();
      } catch {
        // Host start already failed; teardown is best-effort.
      }
      throw err instanceof PluginError
        ? err
        : new PluginError("PLUGIN_HOST_FAILED", pluginErrorMessage(err));
    }
  }

  async health(pluginId: string): Promise<PluginHealth> {
    const host = this.hosts.get(pluginId);
    if (!host || !host.isRunning()) {
      throw new PluginError(
        "PLUGIN_NOT_RUNNING",
        `Plugin '${pluginId}' does not have a running host.`
      );
    }
    return host.health();
  }

  async call(pluginId: string, method: string, params?: unknown): Promise<unknown> {
    const host = this.hosts.get(pluginId);
    if (!host || !host.isRunning()) {
      throw new PluginError(
        "PLUGIN_NOT_RUNNING",
        `Plugin '${pluginId}' does not have a running host.`
      );
    }
    return host.call(method, params);
  }

  async stop(pluginId: string): Promise<void> {
    const host = this.hosts.get(pluginId);
    if (!host) return;
    this.hosts.delete(pluginId);
    await host.stop();
  }

  async shutdownAll(): Promise<void> {
    this.closed = true;
    const ids = [...this.hosts.keys()];
    for (const id of ids) {
      try {
        await this.stop(id);
      } catch {
        // Continue shutting down remaining hosts.
      }
    }
    this.closed = false;
  }

  private createHost(record: PluginRecord): PluginHost {
    const entryPath = resolveConfinedEntry(record.installPath, record.manifest.entry);
    const onCrash = (reason: string): void => {
      const scrubbed = scrubHostError(reason, this.options.extraRedactionSecrets ?? []);
      void this.handleCrash(record.id, scrubbed);
    };

    if (record.manifest.runtime === "in-process") {
      if (!record.bundled) {
        throw new PluginError(
          "PLUGIN_RUNTIME_FORBIDDEN",
          `Plugin '${record.id}' requested runtime 'in-process', which is only allowed for bundled first-party plugins.`
        );
      }
      return createInProcessHost({
        pluginId: record.id,
        entryPath,
        bundled: record.bundled,
        timeouts: this.options.timeouts,
        limits: this.options.limits,
      });
    }

    return new ProcessPluginHost({
      pluginId: record.id,
      pluginDir: record.installPath,
      entryPath,
      runtimeDir: pluginRuntimeDir(this.stateDir, record.id),
      grantedSecrets: record.grantedPermissions.secrets,
      timeouts: this.options.timeouts,
      limits: this.options.limits,
      resolveSecret: this.options.resolveSecret,
      extraRedactionSecrets: this.options.extraRedactionSecrets,
      onCrash,
    });
  }

  private async handleCrash(pluginId: string, reason: string): Promise<void> {
    const host = this.hosts.get(pluginId);
    if (!host) return;
    this.hosts.delete(pluginId);
    try {
      await host.stop();
    } catch {
      // Crash teardown is best-effort; the failure callback still runs.
    }
    await this.onHostFailed?.(pluginId, reason);
  }
}

export { InProcessPluginHost, ProcessPluginHost };
