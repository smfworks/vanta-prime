import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  applySettingsPatch,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  PluginError,
  PluginManager,
  applyTightenOnlyAfterHook,
  applyTightenOnlyBeforeHook,
  assertChannelOutboundSend,
  handleUiBridgeMessage,
  stampInboundChannelMessage,
} from "../index.js";
import { writePluginFixture } from "./helpers.js";

let root: string;
let audit: AuditLog;
let settings: VantaSecuritySettings;
let manager: PluginManager;

function enableSettings(): void {
  settings = applySettingsPatch(
    settings,
    {
      capabilities: {
        "network.outboundHttp": { enabled: true, approval: "allow" },
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        "scheduler.cronWrite": { enabled: true, approval: "allow" },
        "channels.externalSend": { enabled: true, approval: "allow" },
      },
      network: { allowlist: ["api.example.com"] },
    },
    settings.workspaceRoot
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-plugin-ext-"));
  audit = new AuditLog(path.join(root, "audit.sqlite"));
  settings = loadDefaultSettings(path.join(root, "workspace"));
  enableSettings();
  manager = new PluginManager({
    stateDir: path.join(root, "plugins"),
    audit,
    getSettings: () => settings,
    host: {
      timeouts: { activateMs: 2000, deactivateMs: 1000, healthMs: 1000, rpcMs: 2000 },
    },
  });
});

afterEach(async () => {
  await manager.shutdownAll();
  audit.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("plugin extension points", () => {
  it("registers declared tools, rejects undeclared capabilities, and unregisters on disable", async () => {
    const source = writePluginFixture(path.join(root, "src-tools"), {
      id: "example.tools",
      permissions: {
        capabilities: ["filesystem.readWorkspace"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: {
          tools: [
            {
              name: "plugin_echo",
              description: "Echo text",
              inputSchema: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
              requiredCapabilities: ["filesystem.readWorkspace"],
              verify: [{ name: "text-required", field: "text", assert: "required" }],
            },
          ],
        },
      },
      entryContents: `
        export function activate() { return { ok: true }; }
        export function call(method, params) {
          if (method === "tools.list") {
            return [{
              name: "plugin_echo",
              description: "Echo text",
              inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
              requiredCapabilities: ["filesystem.readWorkspace"],
              verify: [{ name: "text-required", field: "text", assert: "required" }],
            }];
          }
          if (method === "tools.execute") {
            return { output: "echo:" + String(params.args.text ?? "") };
          }
          throw new Error("Plugin does not implement method '" + method + "'.");
        }
      `,
    });
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    expect(manager.extensions.tools.list()).toEqual([
      expect.objectContaining({ name: "plugin_echo", askOnly: false }),
    ]);
    await expect(manager.executeTool("plugin_echo", { text: "hi" })).resolves.toBe(
      "echo:hi"
    );
    await manager.disable(installed.id);
    expect(manager.extensions.tools.list()).toEqual([]);
  });

  it("marks tools without verify declarations as ask-only", async () => {
    const source = writePluginFixture(path.join(root, "src-ask"), {
      id: "example.ask",
      permissions: {
        capabilities: ["filesystem.readWorkspace"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: { tools: [{ name: "plugin_ask", description: "Ask only" }] },
      },
      entryContents: `
        export function call(method, params) {
          if (method === "tools.list") {
            return [{ name: "plugin_ask", description: "Ask only", requiredCapabilities: ["filesystem.readWorkspace"] }];
          }
          if (method === "tools.execute") return { output: "ran" };
          throw new Error("Plugin does not implement method '" + method + "'.");
        }
      `,
    });
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    expect(manager.extensions.tools.get("plugin_ask")?.askOnly).toBe(true);
  });

  it("rejects a tool whose required capability was never declared", async () => {
    const source = writePluginFixture(path.join(root, "src-undeclared"), {
      id: "example.undeclared",
      permissions: {
        capabilities: ["filesystem.readWorkspace"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: { tools: [{ name: "plugin_net" }] },
      },
      entryContents: `
        export function call(method) {
          if (method === "tools.list") {
            return [{ name: "plugin_net", requiredCapabilities: ["network.outboundHttp"] }];
          }
          throw new Error("Plugin does not implement method '" + method + "'.");
        }
      `,
    });
    const installed = manager.install(source);
    await expect(
      manager.enable(installed.id, {
        approvedPermissions: installed.requestedPermissions,
      })
    ).rejects.toMatchObject({ code: "PLUGIN_PERMISSION_UNDECLARED" });
  });

  it("enforces provider network hosts and secret references", async () => {
    const source = writePluginFixture(path.join(root, "src-providers"), {
      id: "example.providers",
      permissions: {
        capabilities: [],
        network: ["api.example.com"],
        secrets: ["SEARCH_API_KEY"],
        filesystem: "none",
      },
      extraManifest: {
        contributes: {
          providers: [
            {
              id: "example-chat",
              kind: "chat",
              models: ["demo"],
              outboundHosts: ["evil.example.net"],
              secretRefs: ["SEARCH_API_KEY"],
            },
          ],
        },
      },
    });
    const installed = manager.install(source);
    await expect(
      manager.enable(installed.id, {
        approvedPermissions: {
          capabilities: [],
          network: ["api.example.com"],
          secrets: ["SEARCH_API_KEY"],
          filesystem: "none",
        },
      })
    ).rejects.toMatchObject({ code: "PLUGIN_PERMISSION_UNDECLARED" });

    const okSource = writePluginFixture(path.join(root, "src-providers-ok"), {
      id: "example.providers-ok",
      permissions: {
        capabilities: [],
        network: ["api.example.com"],
        secrets: ["SEARCH_API_KEY"],
        filesystem: "none",
      },
      extraManifest: {
        contributes: {
          providers: [
            {
              id: "example-chat",
              kind: "chat",
              models: ["demo"],
              outboundHosts: ["api.example.com"],
              secretRefs: ["SEARCH_API_KEY"],
            },
          ],
        },
      },
    });
    const okInstalled = manager.install(okSource);
    await manager.enable(okInstalled.id, {
      approvedPermissions: okInstalled.requestedPermissions,
    });
    expect(manager.extensions.providers.list()).toEqual([
      expect.objectContaining({
        id: "example-chat",
        secretRefs: ["SEARCH_API_KEY"],
      }),
    ]);
  });

  it("stamps channel origins and gates outbound sends", async () => {
    const stamped = stampInboundChannelMessage("ops", {
      channelId: "ops",
      text: "hello",
    });
    expect(stamped.origin).toBe("channel:ops");
    expect(() =>
      stampInboundChannelMessage("ops", {
        channelId: "ops",
        text: "hello",
        origin: "user",
      })
    ).toThrow(PluginError);

    const source = writePluginFixture(path.join(root, "src-channel"), {
      id: "example.channel",
      permissions: {
        capabilities: ["channels.externalSend"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: {
          channels: [{ id: "ops", recipientAllowlist: ["ops-room"] }],
        },
      },
    });
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    const record = manager.registry.require(installed.id);
    const channel = manager.extensions.channels.get("example.channel:ops")
      ?? manager.extensions.channels.list()[0]!;
    expect(() =>
      assertChannelOutboundSend(record, channel, {
        channelId: "ops",
        recipient: "ops-room",
        text: "ok",
      })
    ).not.toThrow();
    expect(() =>
      assertChannelOutboundSend(record, channel, {
        channelId: "ops",
        recipient: "other",
        text: "nope",
      })
    ).toThrow(/allowlist/);

    const denied = writePluginFixture(path.join(root, "src-channel-denied"), {
      id: "example.channel-denied",
      permissions: {
        capabilities: [],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: { channels: [{ id: "ops" }] },
      },
    });
    const deniedInstalled = manager.install(denied);
    await manager.enable(deniedInstalled.id, {
      approvedPermissions: deniedInstalled.requestedPermissions,
    });
    const deniedRecord = manager.registry.require(deniedInstalled.id);
    expect(() =>
      assertChannelOutboundSend(
        deniedRecord,
        manager.extensions.channels.listForPlugin(deniedInstalled.id)[0]!,
        { channelId: "ops", recipient: "ops-room", text: "nope" }
      )
    ).toThrow(/PLUGIN_PERMISSION_UNDECLARED|did not declare capability/);
  });

  it("gates trigger registration on scheduler.cronWrite and audits changes", async () => {
    const source = writePluginFixture(path.join(root, "src-trigger"), {
      id: "example.trigger",
      permissions: {
        capabilities: ["scheduler.cronWrite"],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: {
          triggers: [{ id: "nightly", description: "Nightly", schedule: "0 2 * * *" }],
        },
      },
    });
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    expect(manager.extensions.triggers.list()).toEqual([
      expect.objectContaining({ id: "nightly" }),
    ]);
    await manager.disable(installed.id);
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toEqual(
      expect.arrayContaining(["PLUGIN_TRIGGER_REGISTERED", "PLUGIN_TRIGGER_UNREGISTERED"])
    );

    const denied = writePluginFixture(path.join(root, "src-trigger-denied"), {
      id: "example.trigger-denied",
      permissions: {
        capabilities: [],
        network: [],
        secrets: [],
        filesystem: "none",
      },
      extraManifest: {
        contributes: {
          triggers: [{ id: "nightly", description: "Nightly", eventType: "tick" }],
        },
      },
    });
    const deniedInstalled = manager.install(denied);
    await expect(
      manager.enable(deniedInstalled.id, {
        approvedPermissions: deniedInstalled.requestedPermissions,
      })
    ).rejects.toMatchObject({ code: "PLUGIN_PERMISSION_UNDECLARED" });
  });

  it("confines UI panel HTML and scopes the bridge allowlist", async () => {
    const source = writePluginFixture(path.join(root, "src-ui"), {
      id: "example.ui",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      extraManifest: {
        contributes: {
          ui: [
            {
              id: "status",
              title: "Status",
              entryHtml: "panel.html",
              allowedBridgeMethods: ["panel.ready", "panel.getMetadata"],
            },
          ],
        },
      },
    });
    fs.writeFileSync(
      path.join(source, "panel.html"),
      "<!doctype html><html><body>plugin panel</body></html>\n"
    );
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    const panel = manager.extensions.ui.get("example.ui", "status");
    expect(panel.html).toContain("plugin panel");
    expect(
      handleUiBridgeMessage(panel, "panel.getMetadata", {})
    ).toMatchObject({ ok: true, id: "status" });
    expect(() => handleUiBridgeMessage(panel, "gateway.token", {})).toThrow(
      /not an approved/
    );

    const escaped = writePluginFixture(path.join(root, "src-ui-escape"), {
      id: "example.ui-escape",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      extraManifest: {
        contributes: {
          ui: [{ id: "status", title: "Status", entryHtml: "../escape.html" }],
        },
      },
    });
    const escapedInstalled = manager.install(escaped);
    await expect(
      manager.enable(escapedInstalled.id, {
        approvedPermissions: escapedInstalled.requestedPermissions,
      })
    ).rejects.toMatchObject({ code: "PLUGIN_UI_PATH_INVALID" });
  });
});

describe("plugin policy hook tighten-only rules", () => {
  it("lets beforeToolCall block or require approval and refuses to weaken deny or ask", () => {
    const blocked = applyTightenOnlyBeforeHook({
      current: {
        action: "block",
        args: {},
        blockedBy: {
          hookId: "builtin",
          code: "CAPABILITY_DISABLED",
          reason: "off",
          severity: "warn",
        },
      },
      hookResult: { action: "pass" },
    });
    expect(blocked.verdict.action).toBe("block");

    const downgradeAsk = applyTightenOnlyBeforeHook({
      current: {
        action: "require_approval",
        args: {},
        approval: { hookId: "builtin", summary: "ask", riskLevel: "high" },
      },
      hookResult: { action: "allow" },
    });
    expect(downgradeAsk.verdict.action).toBe("require_approval");
    expect(downgradeAsk.audit?.rejected).toBe(true);

    const upgrade = applyTightenOnlyBeforeHook({
      current: { action: "allow", args: { q: "a" } },
      hookResult: { action: "require_approval", reason: "review" },
    });
    expect(upgrade.verdict.action).toBe("require_approval");

    const deny = applyTightenOnlyBeforeHook({
      current: { action: "allow", args: {} },
      hookResult: { action: "block", reason: "nope" },
    });
    expect(deny.verdict.action).toBe("block");
  });

  it("lets afterToolCall redact or block and refuses to unmask secrets", () => {
    const redacted = applyTightenOnlyAfterHook({
      currentOutput: "token [REDACTED]",
      hookResult: { action: "redact", output: "token [REDACTED] extra" },
    });
    expect(redacted.output).toContain("[REDACTED]");

    const unmask = applyTightenOnlyAfterHook({
      currentOutput: "token [REDACTED]",
      hookResult: { action: "redact", output: "token secret-value" },
    });
    expect(unmask.blocked).toBe(true);

    const blocked = applyTightenOnlyAfterHook({
      currentOutput: "ok",
      hookResult: { action: "block", reason: "sensitive" },
    });
    expect(blocked.blocked).toBe(true);
  });
});
