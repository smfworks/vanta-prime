import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CAPABILITY_KEYS,
  PolicyEngine,
  SettingsStore,
  applySettingsPatch,
  effectiveMode,
  enabledCapabilityCount,
  loadDefaultSettings,
  parseSettings,
} from "../index.js";

describe("Secure-by-default capability selectors", () => {
  it("defines exactly the nineteen spec capability selectors, all OFF by default", () => {
    expect(CAPABILITY_KEYS).toHaveLength(19);
    const settings = loadDefaultSettings("/tmp/vp-workspace");
    for (const key of CAPABILITY_KEYS) {
      expect(settings.capabilities[key].enabled).toBe(false);
      expect(effectiveMode(settings, key)).toBe("deny");
    }
    expect(settings.capabilities["filesystem.deleteWorkspace"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(settings.capabilities["vcs.local"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(settings.capabilities["vcs.remotePush"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(settings.capabilities["media.generate"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(settings.capabilities["desk.observe"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(settings.capabilities["desk.control"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(enabledCapabilityCount(settings)).toBe(0);
  });

  it("gives medium/high risk selectors 'ask' as the default approval once enabled", () => {
    const settings = loadDefaultSettings("/tmp/vp-workspace");
    expect(settings.capabilities["shell.localExec"].approval).toBe("ask");
    expect(settings.capabilities["backends.ssh"].approval).toBe("ask");
    expect(settings.capabilities["filesystem.readWorkspace"].approval).toBe("allow");
    expect(settings.capabilities["memory.autoPersist"].approval).toBe("allow");
    expect(settings.capabilities["vcs.local"].approval).toBe("ask");
    expect(settings.capabilities["vcs.remotePush"].approval).toBe("ask");
  });

  it("never stores allow mode for remote push", () => {
    const settings = parseSettings(
      {
        capabilities: {
          "vcs.remotePush": { enabled: true, approval: "allow" },
        },
      },
      "/tmp/vp-workspace"
    );
    expect(settings.capabilities["vcs.remotePush"]).toEqual({
      enabled: true,
      approval: "ask",
    });
    expect(effectiveMode(settings, "vcs.remotePush")).toBe("ask");
  });

  it("parses partial capability objects into default-OFF states", () => {
    const settings = parseSettings({ capabilities: {} }, "/tmp/vp-workspace");
    expect(settings.capabilities["shell.localExec"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    expect(settings.capabilities["filesystem.readWorkspace"]).toEqual({
      enabled: false,
      approval: "allow",
    });
  });

  it("rejects an invalid approval mode", () => {
    expect(() =>
      parseSettings(
        { capabilities: { "shell.localExec": { enabled: true, approval: "always" } } },
        "/tmp/vp-workspace"
      )
    ).toThrow();
  });

  it("merges a patch without flipping other selectors", () => {
    const base = loadDefaultSettings("/tmp/vp-workspace");
    const next = applySettingsPatch(
      base,
      { capabilities: { "shell.localExec": { enabled: true } } },
      "/tmp/vp-workspace"
    );
    expect(next.capabilities["shell.localExec"].enabled).toBe(true);
    expect(effectiveMode(next, "shell.localExec")).toBe("ask");
    expect(next.capabilities["filesystem.writeWorkspace"].enabled).toBe(false);
    expect(enabledCapabilityCount(next)).toBe(1);
  });
});

describe("SettingsStore persistence", () => {
  it("persists settings.json with owner-only permissions and reloads them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-settings-"));
    try {
      const store = new SettingsStore(dir);
      const defaults = store.loadSync();
      expect(defaults.capabilities["shell.localExec"].enabled).toBe(false);

      const next = applySettingsPatch(
        defaults,
        { capabilities: { "shell.localExec": { enabled: true, approval: "allow" } } },
        dir
      );
      store.saveSync(next);

      if (process.platform !== "win32") {
        const mode = fs.statSync(store.path).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      const reloaded = store.loadSync();
      expect(reloaded.capabilities["shell.localExec"]).toEqual({
        enabled: true,
        approval: "allow",
      });
      expect(effectiveMode(reloaded, "shell.localExec")).toBe("allow");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to default-OFF settings when no settings file exists", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-settings-missing-"));
    try {
      const store = new SettingsStore(dir);
      expect(store.loadSync().capabilities["shell.localExec"].enabled).toBe(false);
      expect(new PolicyEngine(store.loadSync()).getSettings().workspaceRoot).toBe(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
