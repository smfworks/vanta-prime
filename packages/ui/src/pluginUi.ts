export const PLUGIN_PANEL_SANDBOX = "allow-scripts";

export const PLUGIN_UI_BRIDGE_TYPE = "vanta.plugin.ui";

/**
 * Panels load through this page (packages/ui/public) instead of srcdoc. A
 * srcdoc frame inherits the console's Content-Security-Policy, which would
 * block the panel's own inline scripts.
 */
export const PLUGIN_FRAME_FILE = "plugin-frame.html";
export const PLUGIN_FRAME_READY = "vanta.plugin.frame.ready";
export const PLUGIN_FRAME_LOAD = "vanta.plugin.frame.load";

export function isPluginFrameReady(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { type?: unknown }).type === PLUGIN_FRAME_READY
  );
}

export interface PluginUiPanelShape {
  pluginId: string;
  id: string;
  title: string;
  entryHtml: string;
  allowedBridgeMethods: string[];
}

export interface PluginUiPanelContentShape extends PluginUiPanelShape {
  html: string;
}

export function pluginPanelSandbox(): string {
  return PLUGIN_PANEL_SANDBOX;
}

export function isPluginBridgeMessage(
  data: unknown
): data is {
  type: typeof PLUGIN_UI_BRIDGE_TYPE;
  pluginId: string;
  panelId: string;
  method: string;
  id?: string;
  params?: unknown;
} {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  return (
    record.type === PLUGIN_UI_BRIDGE_TYPE &&
    typeof record.pluginId === "string" &&
    typeof record.panelId === "string" &&
    typeof record.method === "string"
  );
}

export function isAllowedPluginBridgeSource(
  event: { source: unknown; origin: string },
  iframeWindow: unknown
): boolean {
  if (event.source !== iframeWindow) return false;
  // Sandboxed frames report origin "null".
  return event.origin === "null" || event.origin === "";
}
