import fs from "node:fs";
import path from "node:path";
import { PluginError } from "./errors.js";
import { assertEntryPathShape } from "./manifest.js";
import type { PluginRecord } from "./registry.js";
import {
  PLUGIN_UI_SAFE_BRIDGE_METHODS,
  type PluginUiPanelContent,
  type PluginUiPanelDescriptor,
} from "./extensionTypes.js";

const MAX_PANEL_HTML_BYTES = 256 * 1024;

export function resolveConfinedPluginFile(pluginDir: string, relativePath: string): string {
  try {
    assertEntryPathShape(relativePath);
  } catch (err: unknown) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      err instanceof Error ? err.message : "UI entryHtml path is invalid."
    );
  }
  const root = path.resolve(pluginDir);
  const resolved = path.resolve(root, relativePath);
  const relative = path.relative(root, resolved);
  if (
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    relative.split(path.sep).includes("..")
  ) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      `UI entryHtml '${relativePath}' escapes the plugin directory.`
    );
  }
  if (!fs.existsSync(resolved)) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      `UI entryHtml '${relativePath}' does not exist.`
    );
  }
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      `UI entryHtml '${relativePath}' must be a regular file inside the plugin directory.`
    );
  }
  const realRoot = fs.realpathSync(root);
  const realFile = fs.realpathSync(resolved);
  const realRelative = path.relative(realRoot, realFile);
  if (
    realRelative.startsWith("..") ||
    path.isAbsolute(realRelative) ||
    realRelative.split(path.sep).includes("..")
  ) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      `UI entryHtml '${relativePath}' resolves outside the plugin directory.`
    );
  }
  return realFile;
}

export function readConfinedPanelHtml(pluginDir: string, entryHtml: string): string {
  const filePath = resolveConfinedPluginFile(pluginDir, entryHtml);
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_PANEL_HTML_BYTES) {
    throw new PluginError(
      "PLUGIN_UI_PATH_INVALID",
      `UI panel HTML exceeds the ${MAX_PANEL_HTML_BYTES}-byte limit.`
    );
  }
  return fs.readFileSync(filePath, "utf8");
}

export function assertUiBridgeMethod(
  panel: PluginUiPanelDescriptor,
  method: string
): void {
  const declared = new Set(panel.allowedBridgeMethods);
  const safe = new Set<string>(PLUGIN_UI_SAFE_BRIDGE_METHODS);
  if (!declared.has(method) || !safe.has(method)) {
    throw new PluginError(
      "PLUGIN_UI_BRIDGE_DENIED",
      `UI bridge method '${method}' is not an approved read-only method for panel '${panel.id}'.`
    );
  }
}

export function handleUiBridgeMessage(
  panel: PluginUiPanelDescriptor,
  method: string,
  params: unknown
): Record<string, unknown> {
  assertUiBridgeMethod(panel, method);
  switch (method) {
    case "panel.ready":
      return { ok: true, panelId: panel.id, pluginId: panel.pluginId };
    case "panel.resize": {
      const record =
        params && typeof params === "object" && !Array.isArray(params)
          ? (params as Record<string, unknown>)
          : {};
      const height =
        typeof record.height === "number" && Number.isFinite(record.height)
          ? Math.min(Math.max(Math.round(record.height), 120), 1200)
          : 320;
      return { ok: true, height };
    }
    case "panel.getMetadata":
      return {
        ok: true,
        pluginId: panel.pluginId,
        id: panel.id,
        title: panel.title,
        allowedBridgeMethods: [...panel.allowedBridgeMethods],
      };
    default:
      throw new PluginError(
        "PLUGIN_UI_BRIDGE_DENIED",
        `UI bridge method '${method}' is not permitted.`
      );
  }
}

export class PluginUiRegistry {
  private readonly panels = new Map<string, PluginUiPanelDescriptor & { installPath: string }>();

  list(): PluginUiPanelDescriptor[] {
    return [...this.panels.values()]
      .map(({ installPath: _installPath, ...panel }) => panel)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  get(pluginId: string, panelId: string): PluginUiPanelContent {
    const panel = this.panels.get(`${pluginId}:${panelId}`);
    if (!panel) {
      throw new PluginError(
        "PLUGIN_EXTENSION_INVALID",
        `UI panel '${panelId}' is not active for plugin '${pluginId}'.`
      );
    }
    const html = readConfinedPanelHtml(panel.installPath, panel.entryHtml);
    const { installPath: _installPath, ...descriptor } = panel;
    return { ...descriptor, html };
  }

  register(record: PluginRecord, panel: PluginUiPanelDescriptor): void {
    readConfinedPanelHtml(record.installPath, panel.entryHtml);
    for (const method of panel.allowedBridgeMethods) {
      if (!(PLUGIN_UI_SAFE_BRIDGE_METHODS as readonly string[]).includes(method)) {
        throw new PluginError(
          "PLUGIN_UI_BRIDGE_DENIED",
          `UI panel '${panel.id}' declared unsupported bridge method '${method}'.`
        );
      }
    }
    this.panels.set(`${record.id}:${panel.id}`, {
      ...panel,
      pluginId: record.id,
      installPath: record.installPath,
    });
  }

  unregisterPlugin(pluginId: string): void {
    for (const [key, panel] of this.panels) {
      if (panel.pluginId === pluginId) this.panels.delete(key);
    }
  }

  find(pluginId: string, panelId: string): PluginUiPanelDescriptor | undefined {
    const panel = this.panels.get(`${pluginId}:${panelId}`);
    if (!panel) return undefined;
    const { installPath: _installPath, ...descriptor } = panel;
    return descriptor;
  }
}
