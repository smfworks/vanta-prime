import { describe, expect, it } from "vitest";
import { loadDefaultSettings } from "@vanta-prime/policy";
import {
  PluginError,
  assertPluginPermission,
  intersectPluginPermissions,
} from "../index.js";

function settingsWith(overrides: {
  capabilities?: Record<string, { enabled: boolean }>;
  allowlist?: string[];
}) {
  const settings = loadDefaultSettings("/tmp/vanta-plugin-workspace");
  if (overrides.capabilities) {
    for (const [key, state] of Object.entries(overrides.capabilities)) {
      const current = settings.capabilities[key as keyof typeof settings.capabilities];
      if (current) current.enabled = state.enabled;
    }
  }
  if (overrides.allowlist) settings.network.allowlist = overrides.allowlist;
  return settings;
}

describe("plugin permission intersection and enforcement", () => {
  const requested = {
    capabilities: ["network.outboundHttp" as const],
    network: ["api.example.com"],
    secrets: ["SEARCH_API_KEY"],
    filesystem: "workspace-ro" as const,
  };

  it("never auto-grants requested permissions", () => {
    const review = intersectPluginPermissions(
      requested,
      undefined,
      settingsWith({
        capabilities: {
          "network.outboundHttp": { enabled: true },
          "filesystem.readWorkspace": { enabled: true },
        },
      })
    );
    expect(review.granted.capabilities).toEqual([]);
    expect(review.granted.network).toEqual([]);
    expect(review.granted.secrets).toEqual([]);
    expect(review.granted.filesystem).toBe("none");
  });

  it("grants the intersection of request, approval, and settings", () => {
    const review = intersectPluginPermissions(
      requested,
      requested,
      settingsWith({
        capabilities: {
          "network.outboundHttp": { enabled: true },
          "filesystem.readWorkspace": { enabled: true },
        },
        allowlist: ["api.example.com"],
      })
    );
    expect(review.granted).toEqual(requested);
  });

  it("throws PLUGIN_PERMISSION_UNDECLARED, PLUGIN_PERMISSION_DENIED, or allows", () => {
    const undeclared = {
      id: "example.web-search",
      requested,
      granted: requested,
    };
    expect(() =>
      assertPluginPermission(undeclared, {
        kind: "capability",
        capability: "shell.localExec",
      })
    ).toThrowError(PluginError);
    try {
      assertPluginPermission(undeclared, {
        kind: "secret",
        name: "OTHER_SECRET",
      });
    } catch (err) {
      expect(err).toBeInstanceOf(PluginError);
      expect((err as PluginError).code).toBe("PLUGIN_PERMISSION_UNDECLARED");
    }

    const denied = {
      id: "example.web-search",
      requested,
      granted: {
        capabilities: [],
        network: [],
        secrets: [],
        filesystem: "none" as const,
      },
    };
    try {
      assertPluginPermission(denied, {
        kind: "network",
        host: "api.example.com",
      });
    } catch (err) {
      expect((err as PluginError).code).toBe("PLUGIN_PERMISSION_DENIED");
    }

    expect(() =>
      assertPluginPermission(
        { id: "example.web-search", requested, granted: requested },
        { kind: "filesystem", access: "read" }
      )
    ).not.toThrow();
  });
});
