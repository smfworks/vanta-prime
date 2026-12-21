import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPluginManifest } from "../index.js";
import { createPluginTestHarness, type PluginTestHarness } from "../testing.js";

const harnesses: PluginTestHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.dispose();
  }
});

function writeSdkPlugin(
  root: string,
  options: {
    id: string;
    runtime?: "process" | "in-process";
    askOnly?: boolean;
    undeclared?: boolean;
    hook?: boolean;
  }
): string {
  const pluginDir = path.join(root, options.id);
  fs.mkdirSync(path.join(pluginDir, "dist"), { recursive: true });
  const verify = options.askOnly
    ? ""
    : `verify: [{ name: "text-required", field: "text", assert: "required" }],`;
  const required = options.undeclared
    ? `["network.outboundHttp"]`
    : `[]`;
  const hook = options.hook
    ? `
      if (method === "policyHooks.list") return [{ id: "tighten-echo", beforeToolCall: true, afterToolCall: true }];
      if (method === "policyHooks.beforeToolCall") {
        if (String(params.args?.text ?? "").includes("blocked")) {
          return { action: "block", reason: "blocked by sample hook" };
        }
        return { action: "pass" };
      }
      if (method === "policyHooks.afterToolCall") return { action: "pass" };
    `
    : "";
  const entry = `
    export function activate() { return { ok: true }; }
    export function health() { return { ok: true }; }
    export function call(method, params) {
      if (method === "tools.list") {
        return [{
          name: "plugin_echo",
          description: "Echo text",
          inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          requiredCapabilities: ${required},
          ${verify}
        }];
      }
      if (method === "tools.execute") return { output: "echo:" + String(params.args.text ?? "") };
      ${hook}
      throw new Error("Plugin does not implement method '" + method + "'.");
    }
  `;
  fs.writeFileSync(path.join(pluginDir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  fs.writeFileSync(path.join(pluginDir, "dist/main.js"), entry);
  const manifest = createPluginManifest({
    id: options.id,
    entry: "dist/main.js",
    runtime: options.runtime ?? "process",
    entryContents: entry,
    contributes: {
      tools: ["plugin_echo"],
      ...(options.hook ? { policyHooks: ["tighten-echo"] } : {}),
    },
    permissions: {
      capabilities: options.undeclared ? [] : [],
      network: [],
      secrets: [],
      filesystem: "none",
    },
  });
  fs.writeFileSync(
    path.join(pluginDir, "vanta-plugin.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  return pluginDir;
}

describe("plugin test harness", () => {
  it("installs, enables, invokes a verified tool, and tears down the process host", async () => {
    const harness = await createPluginTestHarness({ host: "process" });
    harnesses.push(harness);
    const pluginDir = writeSdkPlugin(harness.rootDir, { id: "example.harness" });
    const enabled = await harness.installAndEnable(pluginDir, {
      capabilities: [],
      network: [],
      secrets: [],
      filesystem: "none",
    });
    expect(enabled.state).toBe("active");
    const pid = harness.manager.hosts.get(enabled.id)?.pid();
    expect(pid).toBeGreaterThan(0);

    const invoked = await harness.invokeTool("plugin_echo", { text: "hello" });
    expect(invoked.executed).toBe(true);
    expect(invoked.output).toBe("echo:hello");
    expect(invoked.verifier?.status).toBe("pass");
    expect(invoked.audit.some((event) => event.code === "VERIFY_PASS")).toBe(true);

    const health = await harness.checkHealth();
    expect(health[0]).toMatchObject({ ok: true });

    await harness.dispose();
    harnesses.pop();
    expect(pid && isPidAlive(pid)).toBeFalsy();
  });

  it("supports the bundled in-process host", async () => {
    const harness = await createPluginTestHarness({ host: "in-process" });
    harnesses.push(harness);
    const pluginDir = writeSdkPlugin(harness.rootDir, {
      id: "example.inprocess",
      runtime: "in-process",
    });
    const enabled = await harness.installAndEnable(
      pluginDir,
      { capabilities: [], network: [], secrets: [], filesystem: "none" },
      { bundled: true }
    );
    expect(enabled.state).toBe("active");
    const invoked = await harness.invokeTool("plugin_echo", { text: "inproc" });
    expect(invoked.output).toBe("echo:inproc");
  });

  it("asserts undeclared permissions, ask-only tools, and tighten-only hooks", async () => {
    const harness = await createPluginTestHarness();
    harnesses.push(harness);

    const undeclaredDir = writeSdkPlugin(harness.rootDir, {
      id: "example.undeclared",
      undeclared: true,
    });
    await harness.assertUndeclaredPermissionFails(undeclaredDir);

    const askDir = writeSdkPlugin(harness.rootDir, {
      id: "example.ask",
      askOnly: true,
    });
    await harness.installAndEnable(askDir);
    await harness.assertAskOnlyWithoutVerify("plugin_echo");
    await harness.manager.disable("example.ask");
    await harness.manager.remove("example.ask");

    const hookDir = writeSdkPlugin(harness.rootDir, {
      id: "example.hook",
      hook: true,
    });
    await harness.installAndEnable(hookDir);
    harness.assertTightenOnlyHook({ currentAction: "block", hookResult: { action: "pass" } });
    const blocked = await harness.invokeTool("plugin_echo", { text: "blocked" });
    expect(blocked.policy.action).toBe("block");
    const hookResult = await harness.runPolicyHook({
      toolName: "plugin_echo",
      args: { text: "ok" },
    });
    expect(hookResult).toMatchObject({ action: "pass" });
  });
});

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
