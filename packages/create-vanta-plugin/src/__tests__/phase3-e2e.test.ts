import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validatePluginDir } from "@vanta-prime/plugins";
import { createPluginTestHarness, type PluginTestHarness } from "@vanta-prime/plugin-sdk/testing";
import { scaffoldPlugin } from "../index.js";

const harnesses: PluginTestHarness[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.dispose();
  }
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function isPidAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("Phase 3 developer loop", () => {
  it("scaffolds, validates, installs, enables, verifies, checks health, and removes a plugin", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase3-e2e-"));
    dirs.push(root);
    const pluginDir = path.join(root, "example.loop");
    const scaffolded = scaffoldPlugin({
      dir: pluginDir,
      id: "example.loop",
      name: "Example Loop",
      withHook: true,
      withUi: true,
    });

    const validated = validatePluginDir(scaffolded.pluginDir);
    expect(validated.ok, validated.ok ? "" : validated.errors.join("; ")).toBe(true);
    if (!validated.ok) return;
    expect(validated.manifest.integrity.sha256).toBe(scaffolded.integritySha256);
    expect(validated.integrity.actual).toBe(scaffolded.integritySha256);

    const harness = await createPluginTestHarness({ host: "process" });
    harnesses.push(harness);

    const installed = harness.manager.install(scaffolded.pluginDir, { actor: "operator" });
    expect(installed.state).toBe("disabled");
    expect(harness.audit.listAll().some((event) => event.code === "PLUGIN_INSTALLED")).toBe(
      true
    );

    const enabled = await harness.manager.enable(installed.id, {
      actor: "operator",
      approvedPermissions: installed.requestedPermissions,
    });
    expect(enabled.state).toBe("active");
    expect(harness.audit.listAll().some((event) => event.code === "PLUGIN_ENABLED")).toBe(
      true
    );
    const pid = harness.manager.hosts.get(enabled.id)?.pid();
    expect(pid).toBeGreaterThan(0);
    expect(harness.manager.hosts.get(enabled.id)?.constructor.name).toBe("ProcessPluginHost");

    const toolName = harness.manager.extensions.tools.list()[0]?.name;
    expect(toolName).toBeTruthy();
    const invoked = await harness.invokeTool(toolName!, { text: "hello" });
    expect(invoked.policy.action).toBe("allow");
    expect(invoked.verifier?.status).toBe("pass");
    expect(invoked.executed).toBe(true);
    expect(invoked.output).toBe("echo:hello");
    expect(invoked.audit.some((event) => event.code === "VERIFY_PASS")).toBe(true);

    const health = await harness.checkHealth(enabled.id);
    expect(health[0]).toMatchObject({ id: enabled.id, ok: true, running: true });

    await harness.manager.disable(enabled.id, { actor: "operator" });
    await harness.manager.remove(enabled.id, { actor: "operator" });
    expect(isPidAlive(pid)).toBe(false);
    expect(harness.audit.verifyChain()).toMatchObject({ ok: true });
  }, 20_000);
});
