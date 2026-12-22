import { describe, expect, it } from "vitest";
import {
  VANTA_PLUGIN_API_VERSION,
  checkVantaApiRange,
  satisfiesSemVerRange,
} from "../index.js";

describe("plugin API semver ranges", () => {
  it("accepts caret, tilde, comparison, exact, and OR ranges against 1.0.0", () => {
    expect(VANTA_PLUGIN_API_VERSION).toBe("1.0.0");
    expect(satisfiesSemVerRange("1.0.0", "^1.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "^1.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "~1.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", ">=1.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "<=1.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", ">0.9.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "<2.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "=1.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "1.0.0")).toBe(true);
    expect(satisfiesSemVerRange("1.0.0", "^1.0.0 || ^0.2")).toBe(true);
    expect(satisfiesSemVerRange("0.2.0", "^0.2")).toBe(true);
    expect(checkVantaApiRange("^1.0.0").ok).toBe(true);
    expect(checkVantaApiRange(">=1.0.0 <2.0.0").ok).toBe(true);
    expect(checkVantaApiRange("^0.2").ok).toBe(true);
  });

  it("accepts 1.0 plugins on a 1.2.0 host and rejects incompatible majors", () => {
    expect(checkVantaApiRange("^1.0.0", "1.2.0").ok).toBe(true);
    expect(checkVantaApiRange(">=1.0.0 <2.0.0", "1.2.0").ok).toBe(true);
    const major = checkVantaApiRange("^2.0.0");
    expect(major.ok).toBe(false);
    expect(major.reason).toMatch(/incompatible/i);
    const exactMajor = checkVantaApiRange("2.0.0");
    expect(exactMajor.ok).toBe(false);
  });

  it("rejects incompatible ranges with a clear error", () => {
    const result = checkVantaApiRange("^0.3.0");
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/incompatible/i);
  });
});
