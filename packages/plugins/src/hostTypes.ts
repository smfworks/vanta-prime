import type { PluginPermissions } from "./manifest.js";

export interface PluginHealth {
  ok: boolean;
  details?: Record<string, unknown>;
}

export interface PluginActivateContext {
  pluginId: string;
  pluginDir: string;
  apiVersion: string;
  grantedPermissions: PluginPermissions;
  secrets?: Record<string, string>;
}

export interface PluginHostTimeouts {
  activateMs: number;
  deactivateMs: number;
  healthMs: number;
  rpcMs: number;
}

export interface PluginHostLimits {
  maxOldSpaceMb: number;
  maxPayloadBytes: number;
  stderrBufferBytes: number;
  killGraceMs: number;
}

export interface PluginHostOptions {
  timeouts?: Partial<PluginHostTimeouts>;
  limits?: Partial<PluginHostLimits>;
  resolveSecret?: (name: string) => string | undefined | Promise<string | undefined>;
  extraRedactionSecrets?: readonly string[];
}

export const DEFAULT_PLUGIN_HOST_TIMEOUTS: PluginHostTimeouts = {
  activateMs: 10_000,
  deactivateMs: 5_000,
  healthMs: 5_000,
  rpcMs: 15_000,
};

export const DEFAULT_PLUGIN_HOST_LIMITS: PluginHostLimits = {
  maxOldSpaceMb: 256,
  maxPayloadBytes: 1_048_576,
  stderrBufferBytes: 65_536,
  killGraceMs: 2_000,
};

export function resolveHostTimeouts(
  input?: Partial<PluginHostTimeouts>
): PluginHostTimeouts {
  return { ...DEFAULT_PLUGIN_HOST_TIMEOUTS, ...input };
}

export function resolveHostLimits(
  input?: Partial<PluginHostLimits>
): PluginHostLimits {
  return { ...DEFAULT_PLUGIN_HOST_LIMITS, ...input };
}

export interface PluginHost {
  readonly pluginId: string;
  start(context: PluginActivateContext): Promise<void>;
  health(): Promise<PluginHealth>;
  call(method: string, params?: unknown): Promise<unknown>;
  stop(): Promise<void>;
  isRunning(): boolean;
  pid(): number | undefined;
}

export type PluginHostCrashHandler = (reason: string) => void;
