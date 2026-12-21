import { describe, expect, it } from "vitest";
import {
  VANTA_PLUGIN_API_VERSION,
  checkVantaApiRange,
  satisfiesSemVerRange,
} from "../index.js";

describe("plugin API semver ranges", () => {
  it("accepts caret, tilde, comparison, exact, and OR ranges against 0.2.0", () => {
    expect(VANTA_PLUGIN_API_VERSION).toBe("0.2.0");
    expect(satisfiesSemVerRange("0.2.0", "^0.2")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "^0.2.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "~0.2.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", ">=0.2.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "<=0.2.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", ">0.1.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "<0.3.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "=0.2.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "0.2.0")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "^1.0.0 || ^0.2")).toBe(true);
    expect(checkVantaApiRange("^0.2").ok).toBe(true);
  });

  it("rejects incompatible ranges with a clear error", () => {
    const result = checkVantaApiRange("^0.3.0");
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/incompatible/i);
  });
});
