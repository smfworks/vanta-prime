import { describe, expect, it } from "vitest";
import {
  VANTA_API_VERSION,
  VANTA_PLUGIN_API_VERSION,
  computeIntegritySha256,
  createPluginManifest,
  defineChannelContract,
  definePlugin,
  definePolicyHook,
  defineProvider,
  defineTool,
  defineTrigger,
  defineUiPanel,
} from "../index.js";
import { verifierFixtures } from "../testing.js";

describe("plugin SDK", () => {
  it("exports the plugin API version used by the host", () => {
    expect(VANTA_PLUGIN_API_VERSION).toBe("1.0.0");
    expect(VANTA_API_VERSION).toBe("1.0.0");
  });

  it("builds typed contributions and a host-compatible plugin module", async () => {
    const tool = defineTool({
      name: "plugin_echo",
      description: "Echo text",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      verify: [{ name: "text-required", field: "text", assert: "required" }],
      execute: (args) => `echo:${String(args.text ?? "")}`,
    });
    const hook = definePolicyHook({
      id: "tighten-echo",
      onBeforeToolCall: () => ({ action: "pass" }),
    });
    const plugin = definePlugin({
      tools: [tool],
      policyHooks: [hook],
      providers: [
        defineProvider({
          id: "example-chat",
          kind: "chat",
          models: ["demo"],
        }),
      ],
      channels: [defineChannelContract({ id: "ops", recipientAllowlist: ["ops-room"] })],
      triggers: [defineTrigger({ id: "nightly", schedule: "0 2 * * *" })],
      ui: [defineUiPanel({ id: "status", entryHtml: "panel.html" })],
      health: () => ({ ok: true, details: { ready: true } }),
    });

    await expect(plugin.activate({
      pluginId: "example.sdk",
      pluginDir: "/tmp",
      apiVersion: VANTA_PLUGIN_API_VERSION,
      grantedPermissions: {
        capabilities: [],
        network: [],
        secrets: [],
        filesystem: "none",
      },
    })).resolves.toEqual({ ok: true });
    await expect(plugin.health()).resolves.toMatchObject({ ok: true });
    await expect(plugin.call("tools.list")).resolves.toEqual([
      expect.objectContaining({ name: "plugin_echo" }),
    ]);
    await expect(
      plugin.call("tools.execute", { name: "plugin_echo", args: { text: "hi" } })
    ).resolves.toEqual({ output: "echo:hi" });
    await expect(plugin.call("policyHooks.list")).resolves.toEqual([
      expect.objectContaining({ id: "tighten-echo" }),
    ]);
    await expect(plugin.deactivate()).resolves.toEqual({ ok: true });
  });

  it("creates a manifest with a deterministic integrity digest", () => {
    const entry = "export default { activate() { return true; } };\n";
    const manifest = createPluginManifest({
      id: "example.sdk",
      entryContents: entry,
      contributes: { tools: ["plugin_echo"] },
    });
    expect(manifest.integrity.sha256).toBe(computeIntegritySha256(entry));
    expect(manifest.vantaApi).toBe("^1.0.0");
    expect(manifest.runtime).toBe("process");
  });

  it("evaluates prebuilt verifier fixtures", () => {
    expect(
      verifierFixtures.evaluate(
        verifierFixtures.passing.checks,
        verifierFixtures.passing.args
      ).passed
    ).toBe(true);
    expect(
      verifierFixtures.evaluate(
        verifierFixtures.failing.checks,
        verifierFixtures.failing.args
      ).passed
    ).toBe(false);
    expect(verifierFixtures.unverified.checks).toEqual([]);
  });
});
