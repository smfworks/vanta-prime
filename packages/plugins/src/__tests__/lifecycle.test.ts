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
import { PluginError, PluginManager } from "../index.js";
import { writePluginFixture } from "./helpers.js";

let root: string;
let audit: AuditLog;
let settings: VantaSecuritySettings;
let manager: PluginManager;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-plugin-life-"));
  audit = new AuditLog(path.join(root, "audit.sqlite"));
  settings = loadDefaultSettings(path.join(root, "workspace"));
  settings = applySettingsPatch(
    settings,
    {
      capabilities: {
        "network.outboundHttp": { enabled: true, approval: "allow" },
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
      network: { allowlist: ["api.example.com"] },
    },
    settings.workspaceRoot
  );
  manager = new PluginManager({
    stateDir: path.join(root, "plugins"),
    audit,
    getSettings: () => settings,
  });
});

afterEach(async () => {
  await manager.shutdownAll();
  audit.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("plugin lifecycle", () => {
  it("installs disabled, enables after permission review, disables, and removes with audit chain integrity", async () => {
    const source = writePluginFixture(path.join(root, "src"), {
      permissions: {
        capabilities: ["network.outboundHttp"],
        network: ["api.example.com"],
        secrets: ["SEARCH_API_KEY"],
        filesystem: "workspace-ro",
      },
    });

    const installed = manager.install(source, { actor: "operator" });
    expect(installed.state).toBe("disabled");
    expect(installed.grantedPermissions.capabilities).toEqual([]);
    expect(manager.list()).toHaveLength(1);

    const review = manager.reviewEnable(installed.id, installed.requestedPermissions);
    expect(review.granted.capabilities).toEqual(["network.outboundHttp"]);
    expect(review.granted.network).toEqual(["api.example.com"]);
    expect(review.granted.secrets).toEqual(["SEARCH_API_KEY"]);
    expect(review.granted.filesystem).toBe("workspace-ro");

    const enabled = await manager.enable(installed.id, {
      actor: "operator",
      approvedPermissions: installed.requestedPermissions,
    });
    expect(enabled.state).toBe("active");
    expect(enabled.grantedPermissions).toEqual(review.granted);

    const disabled = await manager.disable(installed.id, {
      actor: "operator",
      reason: "maintenance",
    });
    expect(disabled.state).toBe("disabled");

    const removed = await manager.remove(installed.id, { actor: "operator" });
    expect(removed.removed).toBe(true);
    expect(manager.list()).toHaveLength(0);

    const events = audit.listAll();
    expect(events.map((event) => event.code)).toEqual([
      "PLUGIN_INSTALLED",
      "PLUGIN_ENABLED",
      "PLUGIN_DISABLED",
      "PLUGIN_REMOVED",
    ]);
    const enabledEvent = events.find((event) => event.code === "PLUGIN_ENABLED");
    expect(enabledEvent?.reason).toContain("requestedPermissions");
    expect(enabledEvent?.reason).toContain("grantedPermissions");
    expect(audit.verifyChain()).toEqual({ ok: true, count: 4 });
  });

  it("fails closed on enable when the installed entry is tampered", async () => {
    const source = writePluginFixture(path.join(root, "src"));
    const installed = manager.install(source);
    fs.writeFileSync(path.join(installed.installPath, "index.js"), "tampered\n");
    await expect(
      manager.enable(installed.id, {
        approvedPermissions: installed.requestedPermissions,
      })
    ).rejects.toThrow(PluginError);
    try {
      await manager.enable(installed.id, {
        approvedPermissions: installed.requestedPermissions,
      });
    } catch (err) {
      expect((err as PluginError).code).toBe("PLUGIN_INTEGRITY_MISMATCH");
    }
    expect(manager.get(installed.id).state).toBe("error");
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("rejects third-party in-process plugins at install", () => {
    const source = writePluginFixture(path.join(root, "src"), {
      runtime: "in-process",
    });
    expect(() => manager.install(source, { bundled: false })).toThrow(PluginError);
    const bundled = manager.install(source, { bundled: true });
    expect(bundled.bundled).toBe(true);
    expect(bundled.state).toBe("disabled");
  });
});
