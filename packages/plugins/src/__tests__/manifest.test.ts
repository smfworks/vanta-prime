import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PluginError,
  checkVantaApiRange,
  parsePluginManifest,
  validatePluginDir,
} from "../index.js";
import { sha256Hex, writePluginFixture } from "./helpers.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-plugin-manifest-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("plugin manifest validation", () => {
  it("parses a valid manifest", () => {
    const pluginDir = writePluginFixture(dir);
    const raw = fs.readFileSync(path.join(pluginDir, "vanta-plugin.json"), "utf8");
    const manifest = parsePluginManifest(raw);
    expect(manifest.id).toBe("example.web-search");
    expect(manifest.runtime).toBe("process");
    expect(manifest.permissions.filesystem).toBe("none");
    const validated = validatePluginDir(pluginDir);
    expect(validated.ok).toBe(true);
  });

  it("rejects a bad id and version", () => {
    expect(() =>
      parsePluginManifest({
        id: "Bad ID",
        version: "1.0.0",
        vantaApi: "^1.0.0",
        entry: "index.js",
        integrity: { sha256: "a".repeat(64) },
      })
    ).toThrow(PluginError);

    expect(() =>
      parsePluginManifest({
        id: "example.web-search",
        version: "1.0",
        vantaApi: "^1.0.0",
        entry: "index.js",
        integrity: { sha256: "a".repeat(64) },
      })
    ).toThrow(/semver/i);
  });

  it("rejects an incompatible vantaApi range", () => {
    const pluginDir = writePluginFixture(dir, { vantaApi: "^2.0.0" });
    const result = validatePluginDir(pluginDir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("PLUGIN_API_INCOMPATIBLE");
      expect(result.errors.join(" ")).toMatch(/incompatible/i);
    }
    expect(checkVantaApiRange("^1.0.0").ok).toBe(true);
    expect(checkVantaApiRange(">=1.0.0 <2.0.0").ok).toBe(true);
    expect(checkVantaApiRange("^0.2").ok).toBe(true);
    expect(checkVantaApiRange("^2.0.0").ok).toBe(false);
  });

  it("rejects path traversal and absolute entry paths", () => {
    expect(() =>
      parsePluginManifest({
        id: "example.web-search",
        version: "1.0.0",
        vantaApi: "^1.0.0",
        entry: "../escape.js",
        integrity: { sha256: "a".repeat(64) },
      })
    ).toThrow(/entry/i);

    const pluginDir = writePluginFixture(dir);
    const manifestPath = path.join(pluginDir, "vanta-plugin.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      entry: string;
    };
    manifest.entry = "/tmp/escape.js";
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = validatePluginDir(pluginDir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("PLUGIN_ENTRY_INVALID");
  });

  it("rejects third-party in-process runtime and allows bundled in-process", () => {
    const pluginDir = writePluginFixture(dir, { runtime: "in-process" });
    const thirdParty = validatePluginDir(pluginDir, { bundled: false });
    expect(thirdParty.ok).toBe(false);
    if (!thirdParty.ok) {
      expect(thirdParty.code).toBe("PLUGIN_IN_PROCESS_FORBIDDEN");
    }
    const bundled = validatePluginDir(pluginDir, { bundled: true });
    expect(bundled.ok).toBe(true);
  });

  it("rejects unknown capability keys", () => {
    expect(() =>
      parsePluginManifest({
        id: "example.web-search",
        version: "1.0.0",
        vantaApi: "^1.0.0",
        entry: "index.js",
        permissions: { capabilities: ["not.a.capability"] },
        integrity: { sha256: sha256Hex("x") },
      })
    ).toThrow(PluginError);
  });
});
