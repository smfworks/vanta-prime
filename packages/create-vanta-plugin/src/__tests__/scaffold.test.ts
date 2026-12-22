import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validatePluginDir } from "@vanta-prime/plugins";
import { scaffoldPlugin } from "../index.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("scaffoldPlugin", () => {
  it("writes a valid plugin that can be validated immediately", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-scaffold-"));
    dirs.push(root);
    const pluginDir = path.join(root, "hello-plugin");
    const result = scaffoldPlugin({
      dir: pluginDir,
      id: "example.hello",
      name: "Hello Plugin",
      withHook: true,
      withUi: true,
    });
    expect(result.id).toBe("example.hello");
    expect(fs.existsSync(path.join(pluginDir, "dist/main.js"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "src/main.ts"))).toBe(true);
    expect(fs.existsSync(path.join(pluginDir, "panel.html"))).toBe(true);
    const validated = validatePluginDir(pluginDir);
    expect(validated.ok, validated.ok ? "" : validated.errors.join("; ")).toBe(true);
    if (validated.ok) {
      expect(validated.integrity.ok).toBe(true);
      expect(validated.manifest.vantaApi).toBe("^1.0.0");
      expect(validated.manifest.runtime).toBe("process");
    }
    const readme = fs.readFileSync(path.join(pluginDir, "README.md"), "utf8");
    expect(readme).toMatch(/vanta plugins validate/);
    expect(readme).toMatch(/vanta plugins install/);
    expect(readme).toMatch(/vanta plugins enable/);
    expect(readme).toMatch(/vanta plugins health/);
  });
});
