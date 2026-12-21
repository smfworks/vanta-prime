import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PluginError, pluginErrorMessage } from "./errors.js";
import { buildPluginProcessEnv } from "./env.js";
import type {
  PluginActivateContext,
  PluginHealth,
  PluginHost,
  PluginHostCrashHandler,
  PluginHostLimits,
  PluginHostOptions,
  PluginHostTimeouts,
} from "./hostTypes.js";
import { resolveHostLimits, resolveHostTimeouts } from "./hostTypes.js";
import {
  encodeJsonRpc,
  isJsonRpcResponse,
  NdjsonFramer,
  parseJsonRpcLine,
  type JsonRpcResponse,
} from "./rpc.js";
import { VANTA_PLUGIN_API_VERSION } from "./semver.js";
import { BoundedStderrBuffer, scrubHostError } from "./stderrBuffer.js";
import { sleep, withTimeout } from "./timeout.js";
import { resolveWorkerLaunch } from "./workerPath.js";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export interface ProcessPluginHostOptions extends PluginHostOptions {
  pluginId: string;
  pluginDir: string;
  entryPath: string;
  runtimeDir: string;
  grantedSecrets: readonly string[];
  onCrash?: PluginHostCrashHandler;
}

export class ProcessPluginHost implements PluginHost {
  readonly pluginId: string;
  private readonly pluginDir: string;
  private readonly entryPath: string;
  private readonly runtimeDir: string;
  private readonly grantedSecrets: readonly string[];
  private readonly timeouts: PluginHostTimeouts;
  private readonly limits: PluginHostLimits;
  private readonly resolveSecret: PluginHostOptions["resolveSecret"];
  private readonly extraRedactionSecrets: readonly string[];
  private readonly onCrash?: PluginHostCrashHandler;
  private child?: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private framer: NdjsonFramer;
  private stderr: BoundedStderrBuffer;
  private stopping = false;
  private exited = false;
  private started = false;
  private injectedSecrets: string[] = [];

  constructor(options: ProcessPluginHostOptions) {
    this.pluginId = options.pluginId;
    this.pluginDir = options.pluginDir;
    this.entryPath = options.entryPath;
    this.runtimeDir = options.runtimeDir;
    this.grantedSecrets = options.grantedSecrets;
    this.timeouts = resolveHostTimeouts(options.timeouts);
    this.limits = resolveHostLimits(options.limits);
    this.resolveSecret = options.resolveSecret;
    this.extraRedactionSecrets = options.extraRedactionSecrets ?? [];
    this.onCrash = options.onCrash;
    this.framer = new NdjsonFramer(this.limits.maxPayloadBytes);
    this.stderr = new BoundedStderrBuffer(
      this.limits.stderrBufferBytes,
      this.extraRedactionSecrets
    );
  }

  isRunning(): boolean {
    return Boolean(this.child && !this.exited && this.child.exitCode === null);
  }

  pid(): number | undefined {
    return this.child?.pid;
  }

  stderrSnapshot(): string {
    return this.stderr.snapshot();
  }

  async start(context: PluginActivateContext): Promise<void> {
    if (this.isRunning()) {
      throw new PluginError(
        "PLUGIN_INVALID_STATE",
        `Plugin host for '${this.pluginId}' is already running.`
      );
    }
    fs.mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 });
    const env = await buildPluginProcessEnv({
      pluginId: this.pluginId,
      apiVersion: context.apiVersion || VANTA_PLUGIN_API_VERSION,
      homeDir: this.runtimeDir,
      grantedSecrets: this.grantedSecrets,
      resolveSecret: this.resolveSecret,
    });
    this.injectedSecrets = this.grantedSecrets
      .map((name) => env[name])
      .filter((value): value is string => typeof value === "string");
    this.stderr = new BoundedStderrBuffer(this.limits.stderrBufferBytes, [
      ...this.extraRedactionSecrets,
      ...this.injectedSecrets,
    ]);
    this.stopping = false;
    this.exited = false;
    this.started = false;
    this.framer = new NdjsonFramer(this.limits.maxPayloadBytes);

    const launch = resolveWorkerLaunch(this.entryPath, this.limits.maxOldSpaceMb);
    const child = spawn(launch.command, launch.args, {
      cwd: this.pluginDir,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.attach(child);

    try {
      await withTimeout(
        this.waitForSpawn(child),
        this.timeouts.activateMs,
        "host spawn"
      );
      await this.request("activate", context, this.timeouts.activateMs);
      this.started = true;
    } catch (err: unknown) {
      await this.stop();
      throw err instanceof PluginError
        ? err
        : new PluginError("PLUGIN_HOST_FAILED", pluginErrorMessage(err));
    }
  }

  async health(): Promise<PluginHealth> {
    this.assertRunning();
    const result = await this.request("health", undefined, this.timeouts.healthMs);
    return normalizeHealth(result);
  }

  async call(method: string, params?: unknown): Promise<unknown> {
    this.assertRunning();
    if (!method || method === "activate" || method === "deactivate" || method === "health") {
      throw new PluginError(
        "PLUGIN_INVALID_STATE",
        `Plugin RPC method '${method}' is reserved for host lifecycle.`
      );
    }
    return this.request(method, params, this.timeouts.rpcMs);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    if (this.isRunning() && this.started) {
      try {
        await this.request("deactivate", undefined, this.timeouts.deactivateMs);
      } catch {
        // Continue with signal teardown if deactivate fails or times out.
      }
    }
    if (this.isRunning()) {
      child.kill("SIGTERM");
      const exited = await this.waitForExit(this.limits.killGraceMs);
      if (!exited && this.isRunning()) {
        child.kill("SIGKILL");
        await this.waitForExit(this.limits.killGraceMs);
      }
    }
    this.rejectAll(
      new PluginError("PLUGIN_NOT_RUNNING", `Plugin host for '${this.pluginId}' stopped.`)
    );
    this.child = undefined;
    this.started = false;
  }

  private attach(child: ChildProcess): void {
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      try {
        const lines = this.framer.push(chunk);
        for (const line of lines) this.handleLine(line);
      } catch (err: unknown) {
        this.failProtocol(pluginErrorMessage(err));
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      this.stderr.append(chunk);
    });
    child.on("error", (err) => {
      this.exited = true;
      this.rejectAll(
        new PluginError("PLUGIN_HOST_CRASHED", scrubHostError(err.message, this.injectedSecrets))
      );
      if (!this.stopping) {
        this.onCrash?.(scrubHostError(err.message, this.injectedSecrets));
      }
    });
    child.on("exit", (code, signal) => {
      this.exited = true;
      const reason =
        signal != null
          ? `Plugin process exited from signal ${signal}.`
          : `Plugin process exited with code ${code ?? "unknown"}.`;
      this.rejectAll(new PluginError("PLUGIN_HOST_CRASHED", reason));
      if (!this.stopping && this.started) {
        this.onCrash?.(reason);
      } else if (!this.stopping && !this.started && code !== 0) {
        this.onCrash?.(reason);
      }
    });
  }

  private handleLine(line: string): void {
    let message: ReturnType<typeof parseJsonRpcLine>;
    try {
      message = parseJsonRpcLine(line);
    } catch (err: unknown) {
      this.failProtocol(pluginErrorMessage(err));
      return;
    }
    if (!isJsonRpcResponse(message) || typeof message.id !== "number") {
      this.failProtocol("Plugin host received an unexpected JSON-RPC message.");
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    const response = message as JsonRpcResponse;
    if ("error" in response && response.error) {
      pending.reject(
        new PluginError(
          "PLUGIN_HOST_FAILED",
          scrubHostError(response.error.message, this.injectedSecrets)
        )
      );
      return;
    }
    pending.resolve("result" in response ? response.result : null);
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child;
    if (!child?.stdin || !this.isRunning()) {
      return Promise.reject(
        new PluginError(
          "PLUGIN_NOT_RUNNING",
          `Plugin host for '${this.pluginId}' is not running.`
        )
      );
    }
    const id = this.nextId++;
    const payload = encodeJsonRpc({
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    if (Buffer.byteLength(payload, "utf8") > this.limits.maxPayloadBytes) {
      return Promise.reject(
        new PluginError(
          "PLUGIN_PAYLOAD_TOO_LARGE",
          `Plugin host request exceeded the ${this.limits.maxPayloadBytes}-byte limit.`
        )
      );
    }
    const promise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      child.stdin!.write(payload, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(
            new PluginError(
              "PLUGIN_HOST_CRASHED",
              `Failed to write to plugin host stdin: ${err.message}`
            )
          );
        }
      });
    });
    return withTimeout(promise, timeoutMs, method).catch(async (err: unknown) => {
      this.pending.delete(id);
      throw err;
    });
  }

  private failProtocol(reason: string): void {
    const scrubbed = scrubHostError(reason, this.injectedSecrets);
    this.rejectAll(new PluginError("PLUGIN_HOST_PROTOCOL", scrubbed));
    if (!this.stopping) {
      this.onCrash?.(scrubbed);
      void this.stop();
    }
  }

  private rejectAll(err: Error): void {
    for (const [, pending] of this.pending) pending.reject(err);
    this.pending.clear();
  }

  private assertRunning(): void {
    if (!this.isRunning()) {
      throw new PluginError(
        "PLUGIN_NOT_RUNNING",
        `Plugin host for '${this.pluginId}' is not running.`
      );
    }
  }

  private waitForSpawn(child: ChildProcess): Promise<void> {
    if (child.pid) return Promise.resolve();
    return new Promise((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (err) => reject(err));
    });
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    const child = this.child;
    if (!child || this.exited || child.exitCode !== null) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.exited || child.exitCode !== null) return true;
      await sleep(25);
    }
    return this.exited || child.exitCode !== null;
  }
}

export function normalizeHealth(result: unknown): PluginHealth {
  if (result && typeof result === "object" && "ok" in result) {
    const health = result as { ok: unknown; details?: unknown };
    const details =
      health.details && typeof health.details === "object" && !Array.isArray(health.details)
        ? (health.details as Record<string, unknown>)
        : undefined;
    return { ok: health.ok === true, details };
  }
  return { ok: result === true || result == null };
}

export function pluginRuntimeDir(stateDir: string, pluginId: string): string {
  return path.join(stateDir, "runtime", pluginId);
}
