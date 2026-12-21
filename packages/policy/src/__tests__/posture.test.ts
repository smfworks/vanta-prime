import { describe, expect, it } from "vitest";
import {
  CAPABILITY_KEYS,
  HIGH_RISK_CAPABILITY_KEYS,
  POSTURE_PRESET_IDS,
  applyPosturePreset,
  applySettingsPatch,
  enabledCapabilityKeys,
  getPosturePreset,
  hasConfiguredProvider,
  isPlaceholderProviderConfig,
  listPosturePresets,
  loadDefaultSettings,
  needsProviderOnboarding,
  parseSettings,
  posturePresetPatch,
} from "../index.js";

const WORKSPACE = "/tmp/vp-posture-workspace";

describe("posture presets", () => {
  it("exports the four named presets", () => {
    expect(POSTURE_PRESET_IDS).toEqual([
      "locked-down",
      "observer",
      "workspace-assistant",
      "regulatory-analyst",
    ]);
    expect(listPosturePresets()).toHaveLength(4);
  });

  it("only uses valid capability keys and covers every selector", () => {
    for (const preset of listPosturePresets()) {
      expect(Object.keys(preset.capabilities).sort()).toEqual(
        [...CAPABILITY_KEYS].sort()
      );
      for (const key of Object.keys(preset.capabilities)) {
        expect(CAPABILITY_KEYS).toContain(key);
      }
    }
  });

  it("keeps every enabled capability in ask mode", () => {
    for (const preset of listPosturePresets()) {
      for (const key of CAPABILITY_KEYS) {
        const state = preset.capabilities[key];
        if (state.enabled) {
          expect(state.approval).toBe("ask");
        }
      }
    }
  });

  it("never enables high-risk capabilities", () => {
    expect(HIGH_RISK_CAPABILITY_KEYS.length).toBeGreaterThan(0);
    for (const preset of listPosturePresets()) {
      for (const key of HIGH_RISK_CAPABILITY_KEYS) {
        expect(preset.capabilities[key].enabled).toBe(false);
      }
      expect(preset.capabilities["shell.localExec"].enabled).toBe(false);
      expect(preset.capabilities["filesystem.deleteWorkspace"].enabled).toBe(false);
      expect(preset.capabilities["backends.ssh"].enabled).toBe(false);
      expect(preset.capabilities["channels.externalSend"].enabled).toBe(false);
    }
  });

  it("matches the specified capability combinations", () => {
    const locked = getPosturePreset("locked-down");
    expect(enabledCapabilityKeys(locked)).toEqual([]);
    expect(locked.regulatoryEnabled).toBe(false);

    const observer = getPosturePreset("observer");
    expect(enabledCapabilityKeys(observer)).toEqual(["filesystem.readWorkspace"]);
    expect(observer.capabilities["filesystem.readWorkspace"]).toEqual({
      enabled: true,
      approval: "ask",
    });
    expect(observer.regulatoryEnabled).toBe(false);

    const assistant = getPosturePreset("workspace-assistant");
    expect(enabledCapabilityKeys(assistant)).toEqual([
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
      "memory.autoPersist",
    ]);
    expect(assistant.regulatoryEnabled).toBe(false);

    const analyst = getPosturePreset("regulatory-analyst");
    expect(enabledCapabilityKeys(analyst)).toEqual(["filesystem.readWorkspace"]);
    expect(analyst.regulatoryEnabled).toBe(true);
  });

  it("round-trips cleanly through settings validation", () => {
    const defaults = loadDefaultSettings(WORKSPACE);
    for (const id of POSTURE_PRESET_IDS) {
      const patch = posturePresetPatch(id);
      const merged = applySettingsPatch(defaults, patch, WORKSPACE);
      const reparsed = parseSettings(merged, WORKSPACE);
      const applied = applyPosturePreset(defaults, id, WORKSPACE);

      expect(reparsed.regulatory.enabled).toBe(getPosturePreset(id).regulatoryEnabled);
      expect(applied.regulatory.enabled).toBe(getPosturePreset(id).regulatoryEnabled);

      for (const key of CAPABILITY_KEYS) {
        const expected = getPosturePreset(id).capabilities[key];
        expect(reparsed.capabilities[key]).toEqual(expected);
        expect(applied.capabilities[key]).toEqual(expected);
        if (expected.enabled) {
          expect(reparsed.capabilities[key].approval).toBe("ask");
        }
      }
    }
  });

  it("treats missing or placeholder providers as needing onboarding", () => {
    expect(hasConfiguredProvider(undefined)).toBe(false);
    expect(hasConfiguredProvider({ entries: [] })).toBe(false);
    expect(needsProviderOnboarding(undefined)).toBe(true);

    const defaults = loadDefaultSettings(WORKSPACE);
    expect(isPlaceholderProviderConfig(defaults.providers)).toBe(true);
    expect(needsProviderOnboarding(defaults.providers)).toBe(true);

    expect(
      needsProviderOnboarding({
        activeId: "hosted",
        entries: [
          {
            id: "hosted",
            label: "Hosted",
            kind: "openai-compatible",
            baseUrl: "http://127.0.0.1:8080/v1",
            model: "local-model",
          },
        ],
      })
    ).toBe(false);
  });
});
