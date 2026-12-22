import { describe, expect, it } from "vitest";
import { checkVantaApiRange, satisfiesSemVerRange } from "../index.js";
import { validatePluginDir } from "../validate.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("plugin semver edge cases", () => {
  it("does not let a prerelease satisfy a non-prerelease caret range", () => {
    expect(satisfiesSemVerRange("1.0.0-beta.1", "^1.0.0")).toBe(false);
    expect(satisfiesSemVerRange("1.0.0", "^1.0.0")).toBe(true);
  });

  it("treats a bare 1.0 range as 1.0.x", () => {
    expect(satisfiesSemVerRange("1.0.4", "1.0")).toBe(true);
    expect(satisfiesSemVerRange("1.1.0", "1.0")).toBe(false);
  });

  it("keeps the 0.2.x compatibility window tight", () => {
    expect(checkVantaApiRange("^0.2").ok).toBe(true);
    expect(checkVantaApiRange(">=0.2.0 <0.4.0").ok).toBe(false);
  });

  it("maps malformed ranges to PLUGIN_INVALID_MANIFEST", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-semver-"));
    fs.writeFileSync(
      path.join(dir, "vanta-plugin.json"),
      JSON.stringify({
        id: "bad-range",
        name: "Bad",
        version: "1.0.0",
        vantaApi: "not a range",
        entry: "dist/main.js",
        runtime: "process",
        permissions: [],
        integrity: { sha256: "a".repeat(64) },
      })
    );
    const result = validatePluginDir(dir, { requireIntegrity: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("PLUGIN_INVALID_MANIFEST");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
