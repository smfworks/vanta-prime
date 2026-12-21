import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  applySettingsPatch,
  loadDefaultSettings,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  InProcessPluginHost,
  PluginError,
  PluginManager,
  ProcessPluginHost,
} from "../index.js";
import { writePluginFixture } from "./helpers.js";

let root: string;
let audit: AuditLog;
let settings: VantaSecuritySettings;
let manager: PluginManager;

function isPidAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 4000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for condition.");
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vp-plugin-host-"));
  audit = new AuditLog(path.join(root, "audit.sqlite"));
  settings = loadDefaultSettings(path.join(root, "workspace"));
  settings = applySettingsPatch(
    settings,
    {
      capabilities: {
        "network.outboundHttp": { enabled: true, approval: "allow" },
      },
    },
    settings.workspaceRoot
  );
  manager = new PluginManager({
    stateDir: path.join(root, "plugins"),
    audit,
    getSettings: () => settings,
    host: {
      timeouts: {
        activateMs: 1500,
        deactivateMs: 1000,
        healthMs: 1000,
        rpcMs: 1500,
      },
    },
  });
});

afterEach(async () => {
  await manager.shutdownAll();
  audit.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("plugin hosts", () => {
  it("activates an out-of-process plugin, checks health, echoes RPC, and exits the child", async () => {
    const source = writePluginFixture(path.join(root, "src"), {
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export function activate() { return { ok: true }; }
        export function health() { return { ok: true, details: { ready: true } }; }
        export function echo(params) { return params; }
        export function deactivate() { return { ok: true }; }
      `,
    });
    const installed = manager.install(source);
    const enabled = await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    expect(enabled.state).toBe("active");
    const host = manager.hosts.get(installed.id);
    expect(host?.isRunning()).toBe(true);
    const pid = host?.pid();
    expect(pid).toBeGreaterThan(0);

    const reports = await manager.checkHealth(installed.id);
    expect(reports[0]).toMatchObject({ id: installed.id, ok: true, running: true });

    await expect(manager.call(installed.id, "echo", { ping: "pong" })).resolves.toEqual({
      ping: "pong",
    });

    await manager.disable(installed.id);
    await waitFor(() => !isPidAlive(pid));
    expect(isPidAlive(pid)).toBe(false);
  });

  it("passes only granted secrets into the child environment", async () => {
    const previous = {
      VANTA_GATEWAY_TOKEN: process.env.VANTA_GATEWAY_TOKEN,
      SECRET_NOT_GRANTED: process.env.SECRET_NOT_GRANTED,
      GRANTED_KEY: process.env.GRANTED_KEY,
    };
    process.env.VANTA_GATEWAY_TOKEN = "gateway-token-value-should-not-leak";
    process.env.SECRET_NOT_GRANTED = "undeclared-secret-value";
    process.env.GRANTED_KEY = "granted-secret-value";
    try {
      const source = writePluginFixture(path.join(root, "src"), {
        id: "example.env-probe",
        permissions: {
          capabilities: [],
          network: [],
          secrets: ["GRANTED_KEY"],
          filesystem: "none",
        },
        entryContents: `
          export function inspectEnv() {
            return {
              granted: process.env.GRANTED_KEY ?? null,
              gateway: process.env.VANTA_GATEWAY_TOKEN ?? null,
              undeclared: process.env.SECRET_NOT_GRANTED ?? null,
              keys: Object.keys(process.env).sort(),
            };
          }
        `,
      });
      const installed = manager.install(source);
      await manager.enable(installed.id, {
        approvedPermissions: installed.requestedPermissions,
      });
      const snapshot = (await manager.call(installed.id, "inspectEnv")) as {
        granted: string | null;
        gateway: string | null;
        undeclared: string | null;
        keys: string[];
      };
      expect(snapshot.granted).toBe("granted-secret-value");
      expect(snapshot.gateway).toBeNull();
      expect(snapshot.undeclared).toBeNull();
      expect(snapshot.keys).not.toContain("VANTA_GATEWAY_TOKEN");
      expect(snapshot.keys).not.toContain("SECRET_NOT_GRANTED");
      expect(snapshot.keys).toContain("GRANTED_KEY");
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("auto-disables and audits when activate times out", async () => {
    const source = writePluginFixture(path.join(root, "src"), {
      id: "example.slow-activate",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export async function activate() {
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      `,
    });
    const installed = manager.install(source);
    await expect(
      manager.enable(installed.id, {
        approvedPermissions: installed.requestedPermissions,
      })
    ).rejects.toBeInstanceOf(PluginError);
    const current = manager.get(installed.id);
    expect(current.state).toBe("disabled");
    expect(current.lastError).toMatch(/timed out/i);
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("PLUGIN_HOST_FAILED");
    expect(codes).toContain("PLUGIN_DISABLED");
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("auto-disables and audits when health returns ok=false", async () => {
    const source = writePluginFixture(path.join(root, "src"), {
      id: "example.unhealthy",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export function health() { return { ok: false, details: { reason: "not-ready" } }; }
      `,
    });
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    const reports = await manager.checkHealth(installed.id);
    expect(reports[0]?.ok).toBe(false);
    expect(manager.get(installed.id).state).toBe("disabled");
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("PLUGIN_HOST_FAILED");
    expect(codes).toContain("PLUGIN_DISABLED");
  });

  it("auto-disables, audits, and cleans up after a child crash", async () => {
    const source = writePluginFixture(path.join(root, "src"), {
      id: "example.crash",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export function activate() { return { ok: true }; }
        export function crash() { process.exit(1); }
      `,
    });
    const installed = manager.install(source);
    await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    const pid = manager.hosts.get(installed.id)?.pid();
    await expect(manager.call(installed.id, "crash")).rejects.toBeInstanceOf(PluginError);
    await waitFor(() => manager.get(installed.id).state === "disabled");
    await waitFor(() => !isPidAlive(pid));
    expect(manager.get(installed.id).state).toBe("disabled");
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("PLUGIN_HOST_FAILED");
    expect(codes).toContain("PLUGIN_DISABLED");
  });

  it("runs bundled plugins in-process and forbids non-bundled in-process hosts", async () => {
    const source = writePluginFixture(path.join(root, "src"), {
      id: "example.bundled",
      runtime: "in-process",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export function activate() { return { ok: true }; }
        export function health() { return { ok: true }; }
        export function echo(params) { return params; }
      `,
    });
    const installed = manager.install(source, { bundled: true });
    const enabled = await manager.enable(installed.id, {
      approvedPermissions: installed.requestedPermissions,
    });
    expect(enabled.state).toBe("active");
    expect(manager.hosts.get(installed.id)).toBeInstanceOf(InProcessPluginHost);
    await expect(manager.call(installed.id, "echo", { n: 1 })).resolves.toEqual({ n: 1 });

    expect(
      () =>
        new InProcessPluginHost({
          pluginId: "example.third-party",
          entryPath: path.join(installed.installPath, "index.js"),
          bundled: false,
        })
    ).not.toThrow();
    const forbidden = new InProcessPluginHost({
      pluginId: "example.third-party",
      entryPath: path.join(installed.installPath, "index.js"),
      bundled: false,
    });
    await expect(
      forbidden.start({
        pluginId: "example.third-party",
        pluginDir: installed.installPath,
        apiVersion: "0.2.0",
        grantedPermissions: installed.grantedPermissions,
      })
    ).rejects.toMatchObject({ code: "PLUGIN_RUNTIME_FORBIDDEN" });
  });

  it("fails closed on oversized or malformed plugin stdout without hanging", async () => {
    const oversized = writePluginFixture(path.join(root, "src-oversize"), {
      id: "example.oversize",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export function activate() {
          process.stdout.write("x".repeat(2_000_000));
          return { ok: true };
        }
      `,
    });
    const oversizedInstalled = manager.install(oversized);
    await expect(
      manager.enable(oversizedInstalled.id, {
        approvedPermissions: oversizedInstalled.requestedPermissions,
      })
    ).rejects.toBeInstanceOf(PluginError);
    expect(manager.get(oversizedInstalled.id).state).toBe("disabled");

    const malformed = writePluginFixture(path.join(root, "src-malformed"), {
      id: "example.malformed",
      permissions: { capabilities: [], network: [], secrets: [], filesystem: "none" },
      entryContents: `
        export function activate() {
          process.stdout.write("this is not json-rpc\\n");
          return { ok: true };
        }
      `,
    });
    const malformedInstalled = manager.install(malformed);
    await expect(
      manager.enable(malformedInstalled.id, {
        approvedPermissions: malformedInstalled.requestedPermissions,
      })
    ).rejects.toBeInstanceOf(PluginError);
    expect(manager.get(malformedInstalled.id).state).toBe("disabled");
  });

  it("constructs a process host with a stripped environment helper", () => {
    const host = new ProcessPluginHost({
      pluginId: "example.web-search",
      pluginDir: root,
      entryPath: path.join(root, "missing.js"),
      runtimeDir: path.join(root, "runtime"),
      grantedSecrets: [],
    });
    expect(host.isRunning()).toBe(false);
  });
});
