import { pathToFileURL } from "node:url";
import { PluginError, pluginErrorMessage } from "./errors.js";
import type {
  PluginActivateContext,
  PluginHealth,
  PluginHost,
  PluginHostOptions,
  PluginHostTimeouts,
} from "./hostTypes.js";
import { resolveHostTimeouts } from "./hostTypes.js";
import { normalizeHealth } from "./processHost.js";
import { withTimeout } from "./timeout.js";

interface PluginModule {
  activate?: (context: unknown) => unknown;
  deactivate?: () => unknown;
  health?: () => unknown;
  call?: (method: string, params: unknown) => unknown;
  default?: PluginModule;
  [key: string]: unknown;
}

export interface InProcessPluginHostOptions extends PluginHostOptions {
  pluginId: string;
  entryPath: string;
  bundled: boolean;
}

function asPlugin(mod: PluginModule): PluginModule {
  if (mod.default && typeof mod.default === "object") {
    return { ...mod, ...mod.default };
  }
  return mod;
}

export class InProcessPluginHost implements PluginHost {
  readonly pluginId: string;
  private readonly entryPath: string;
  private readonly bundled: boolean;
  private readonly timeouts: PluginHostTimeouts;
  private plugin?: PluginModule;
  private running = false;

  constructor(options: InProcessPluginHostOptions) {
    this.pluginId = options.pluginId;
    this.entryPath = options.entryPath;
    this.bundled = options.bundled;
    this.timeouts = resolveHostTimeouts(options.timeouts);
  }

  isRunning(): boolean {
    return this.running;
  }

  pid(): number | undefined {
    return this.running ? process.pid : undefined;
  }

  async start(context: PluginActivateContext): Promise<void> {
    if (!this.bundled) {
      throw new PluginError(
        "PLUGIN_RUNTIME_FORBIDDEN",
        `Plugin '${this.pluginId}' cannot run in-process unless it is a bundled first-party plugin.`
      );
    }
    if (this.running) {
      throw new PluginError(
        "PLUGIN_INVALID_STATE",
        `Plugin host for '${this.pluginId}' is already running.`
      );
    }
    try {
      const loaded = asPlugin(
        (await import(pathToFileURL(this.entryPath).href)) as PluginModule
      );
      this.plugin = loaded;
      if (typeof loaded.activate === "function") {
        await withTimeout(
          Promise.resolve(loaded.activate(context)),
          this.timeouts.activateMs,
          "activate"
        );
      }
      this.running = true;
    } catch (err: unknown) {
      this.plugin = undefined;
      this.running = false;
      throw err instanceof PluginError
        ? err
        : new PluginError("PLUGIN_HOST_FAILED", pluginErrorMessage(err));
    }
  }

  async health(): Promise<PluginHealth> {
    this.assertRunning();
    const plugin = this.plugin!;
    if (typeof plugin.health !== "function") return { ok: true };
    const result = await withTimeout(
      Promise.resolve(plugin.health()),
      this.timeouts.healthMs,
      "health"
    );
    return normalizeHealth(result);
  }

  async call(method: string, params?: unknown): Promise<unknown> {
    this.assertRunning();
    const plugin = this.plugin!;
    const invoke = async (): Promise<unknown> => {
      if (typeof plugin.call === "function") {
        return plugin.call(method, params);
      }
      const named = plugin[method];
      if (typeof named === "function") {
        return (named as (params: unknown) => unknown)(params);
      }
      throw new PluginError(
        "PLUGIN_HOST_FAILED",
        `Plugin does not implement method '${method}'.`
      );
    };
    return withTimeout(invoke(), this.timeouts.rpcMs, method);
  }

  async stop(): Promise<void> {
    const plugin = this.plugin;
    this.running = false;
    this.plugin = undefined;
    if (plugin && typeof plugin.deactivate === "function") {
      try {
        await withTimeout(
          Promise.resolve(plugin.deactivate()),
          this.timeouts.deactivateMs,
          "deactivate"
        );
      } catch {
        // Fail closed on stop: the host is already marked stopped.
      }
    }
  }

  private assertRunning(): void {
    if (!this.running || !this.plugin) {
      throw new PluginError(
        "PLUGIN_NOT_RUNNING",
        `Plugin host for '${this.pluginId}' is not running.`
      );
    }
  }
}

export function createInProcessHost(
  options: InProcessPluginHostOptions
): InProcessPluginHost {
  if (!options.bundled) {
    throw new PluginError(
      "PLUGIN_RUNTIME_FORBIDDEN",
      `Plugin '${options.pluginId}' cannot run in-process unless it is a bundled first-party plugin.`
    );
  }
  return new InProcessPluginHost(options);
}
