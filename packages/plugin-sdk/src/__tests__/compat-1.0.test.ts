import { describe, expect, it } from "vitest";
import { PluginError, assertVantaApiRange, checkVantaApiRange } from "@vanta-prime/plugins";
import { VANTA_API_VERSION } from "../index.js";

describe("plugin SDK 1.0 compatibility", () => {
  it("exports VANTA_API_VERSION 1.0.0", () => {
    expect(VANTA_API_VERSION).toBe("1.0.0");
  });

  it("accepts 1.0.0 and 1.2.0 minor bumps and keeps 0.2 plugins compatible", () => {
    expect(checkVantaApiRange("^1.0.0").ok).toBe(true);
    expect(checkVantaApiRange(">=1.0.0 <2.0.0").ok).toBe(true);
    expect(checkVantaApiRange("^1.0.0", "1.2.0").ok).toBe(true);
    expect(checkVantaApiRange(">=1.0.0 <2.0.0", "1.2.0").ok).toBe(true);
    expect(checkVantaApiRange("^0.2").ok).toBe(true);
  });

  it("rejects incompatible major 2.0.0 with PLUGIN_API_INCOMPATIBLE", () => {
    expect(checkVantaApiRange("^2.0.0").ok).toBe(false);
    expect(checkVantaApiRange("2.0.0").ok).toBe(false);
    try {
      assertVantaApiRange("^2.0.0");
      throw new Error("expected incompatible major to fail");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(PluginError);
      expect((err as PluginError).code).toBe("PLUGIN_API_INCOMPATIBLE");
    }
  });
});
