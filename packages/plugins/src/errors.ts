export const PLUGIN_ERROR_CODES = [
  "PLUGIN_INVALID_MANIFEST",
  "PLUGIN_API_INCOMPATIBLE",
  "PLUGIN_ENTRY_INVALID",
  "PLUGIN_IN_PROCESS_FORBIDDEN",
  "PLUGIN_RUNTIME_FORBIDDEN",
  "PLUGIN_INTEGRITY_MISMATCH",
  "PLUGIN_PERMISSION_UNDECLARED",
  "PLUGIN_PERMISSION_DENIED",
  "PLUGIN_NOT_FOUND",
  "PLUGIN_ALREADY_INSTALLED",
  "PLUGIN_NOT_ACTIVE",
  "PLUGIN_ALREADY_ACTIVE",
  "PLUGIN_INVALID_STATE",
  "PLUGIN_HOST_TIMEOUT",
  "PLUGIN_HOST_CRASHED",
  "PLUGIN_HOST_PROTOCOL",
  "PLUGIN_HOST_FAILED",
  "PLUGIN_PAYLOAD_TOO_LARGE",
  "PLUGIN_NOT_RUNNING",
  "PLUGIN_TOOL_UNDECLARED",
  "PLUGIN_EXTENSION_INVALID",
  "PLUGIN_HOOK_REJECTED",
  "PLUGIN_UI_PATH_INVALID",
  "PLUGIN_UI_BRIDGE_DENIED",
  "PLUGIN_CHANNEL_ORIGIN_INVALID",
  "PLUGIN_CHANNEL_SEND_DENIED",
] as const;

export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[number];

export class PluginError extends Error {
  readonly code: PluginErrorCode;

  constructor(code: PluginErrorCode, message: string) {
    super(message);
    this.name = "PluginError";
    this.code = code;
  }
}

export function isPluginError(value: unknown): value is PluginError {
  return value instanceof PluginError;
}

export function pluginErrorMessage(err: unknown): string {
  if (err instanceof PluginError) return `${err.code}: ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}
