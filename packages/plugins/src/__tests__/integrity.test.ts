import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PluginError,
  computePluginIntegrity,
  validatePluginDir,
  verifyPluginIntegrity,
} from "../index.js";
import { writePluginFixture } from "./helpers.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-plugin-integrity-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("plugin integrity", () => {
  it("accepts a matching entry sha256", () => {
    const pluginDir = writePluginFixture(dir);
    const digest = computePluginIntegrity(pluginDir);
    const verified = verifyPluginIntegrity(pluginDir);
    expect(verified.ok).toBe(true);
    expect(verified.actual).toBe(digest);
    expect(validatePluginDir(pluginDir).ok).toBe(true);
  });

  it("fails closed with PLUGIN_INTEGRITY_MISMATCH when the entry is modified", () => {
    const pluginDir = writePluginFixture(dir);
    fs.writeFileSync(path.join(pluginDir, "index.js"), "tampered\n");
    const verified = verifyPluginIntegrity(pluginDir);
    expect(verified.ok).toBe(false);
    const result = validatePluginDir(pluginDir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("PLUGIN_INTEGRITY_MISMATCH");
    }
    expect(() => {
      throw new PluginError("PLUGIN_INTEGRITY_MISMATCH", "mismatch");
    }).toThrow(/mismatch/);
  });
});
