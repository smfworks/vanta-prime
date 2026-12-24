import { expect, it, vi } from "vitest";
import { inspectorMode, readInspectorPreference, saveInspectorPreference, workspaceBreakpoint } from "../workspaceLayout.js";

it("classifies each workspace threshold", () => {
  expect([320, 480, 768, 1024, 1280, 1440, 1680].map(workspaceBreakpoint)).toEqual([
    "phone", "compact", "tablet", "desktop", "standard", "wide", "expanded",
  ]);
});

it("preserves the conversation measure at scaled and constrained widths", () => {
  expect(inspectorMode(1280, 1280, "auto")).toBe("overlay");
  expect(inspectorMode(1440, 1255, "auto")).toBe("overlay");
  expect(inspectorMode(1680, 1256, "auto")).toBe("docked");
  expect(inspectorMode(1920, 1352, "auto", 20)).toBe("overlay");
  expect(inspectorMode(1920, 1352, "overlay")).toBe("overlay");
});

it("persists only known layout choices and tolerates unavailable storage", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  try {
    expect(readInspectorPreference()).toBe("auto");
    saveInspectorPreference("overlay");
    expect(readInspectorPreference()).toBe("overlay");
    vi.stubGlobal("localStorage", null);
    saveInspectorPreference("auto");
    expect(readInspectorPreference()).toBe("auto");
  } finally {
    vi.unstubAllGlobals();
  }
});
