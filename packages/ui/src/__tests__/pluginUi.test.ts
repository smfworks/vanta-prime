import { describe, expect, it } from "vitest";
import {
  isAllowedPluginBridgeSource,
  isPluginBridgeMessage,
  pluginPanelSandbox,
} from "../pluginUi.js";

describe("plugin UI sandbox helpers", () => {
  it("sandboxes plugin panels without same-origin or token access", () => {
    expect(pluginPanelSandbox()).toBe("allow-scripts");
    expect(pluginPanelSandbox()).not.toContain("allow-same-origin");
  });

  it("accepts only well-formed bridge messages from the sandboxed frame", () => {
    expect(
      isPluginBridgeMessage({
        type: "vanta.plugin.ui",
        pluginId: "example.ui",
        panelId: "status",
        method: "panel.ready",
      })
    ).toBe(true);
    expect(isPluginBridgeMessage({ type: "other" })).toBe(false);
    const frame = {};
    expect(isAllowedPluginBridgeSource({ source: frame, origin: "null" }, frame)).toBe(
      true
    );
    expect(
      isAllowedPluginBridgeSource({ source: {}, origin: "https://example.com" }, frame)
    ).toBe(false);
  });
});
