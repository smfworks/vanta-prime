import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const cliSrc = path.join(repoRoot, "packages/cli/src/bin.ts");
const homes: string[] = [];

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-plugins-"));
  homes.push(home);
  return home;
}

function runCli(args: string[], home: string): CliResult {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cliSrc, "--home", home, ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        VANTA_HOME: home,
      },
      timeout: 20_000,
    }
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function writePlugin(root: string): string {
  const pluginDir = path.join(root, "example.web-search");
  const entry = "export function activate() { return true; }\n";
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  fs.writeFileSync(path.join(pluginDir, "index.js"), entry);
  const sha256 = crypto.createHash("sha256").update(entry).digest("hex");
  fs.writeFileSync(
    path.join(pluginDir, "vanta-plugin.json"),
    `${JSON.stringify(
      {
        id: "example.web-search",
        version: "1.0.0",
        vantaApi: "^1.0.0",
        entry: "index.js",
        runtime: "process",
        permissions: {
          capabilities: ["network.outboundHttp"],
          network: ["api.example.com"],
          secrets: ["SEARCH_API_KEY"],
          filesystem: "none",
        },
        integrity: { sha256 },
      },
      null,
      2
    )}\n`
  );
  return pluginDir;
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe("vanta plugins", () => {
  it("validates, installs, reviews, enables, lists, inspects, disables, and removes", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const pluginDir = writePlugin(path.join(home, "src"));

    const validated = runCli(["plugins", "validate", pluginDir, "--json"], home);
    expect(validated.status, validated.stderr + validated.stdout).toBe(0);
    expect(JSON.parse(validated.stdout)).toMatchObject({ ok: true });

    const installed = runCli(["plugins", "install", pluginDir, "--json"], home);
    expect(installed.status, installed.stderr + installed.stdout).toBe(0);
    expect(JSON.parse(installed.stdout)).toMatchObject({
      ok: true,
      plugin: { id: "example.web-search", state: "disabled" },
    });

    const listed = runCli(["plugins", "list", "--json"], home);
    expect(listed.status).toBe(0);
    expect(JSON.parse(listed.stdout).plugins).toHaveLength(1);

    const review = runCli(["plugins", "enable", "example.web-search"], home);
    expect(review.status).toBe(1);
    expect(review.stdout).toMatch(/Permission review/);
    expect(review.stdout).toMatch(/--yes/);

    const enabled = runCli(
      ["plugins", "enable", "example.web-search", "--yes", "--json"],
      home
    );
    expect(enabled.status, enabled.stderr + enabled.stdout).toBe(0);
    expect(JSON.parse(enabled.stdout)).toMatchObject({
      ok: true,
      plugin: { state: "active" },
    });

    const inspected = runCli(
      ["plugins", "inspect", "example.web-search", "--json"],
      home
    );
    expect(inspected.status).toBe(0);
    expect(JSON.parse(inspected.stdout).plugin.id).toBe("example.web-search");

    const health = runCli(
      ["plugins", "health", "example.web-search", "--json"],
      home
    );
    expect(health.status, health.stderr + health.stdout).toBe(0);
    expect(JSON.parse(health.stdout)).toMatchObject({
      ok: true,
      reports: [expect.objectContaining({ id: "example.web-search", ok: true })],
    });

    const disabled = runCli(
      ["plugins", "disable", "example.web-search", "--json"],
      home
    );
    expect(disabled.status).toBe(0);

    const removed = runCli(
      ["plugins", "remove", "example.web-search", "--json"],
      home
    );
    expect(removed.status).toBe(0);
    const empty = runCli(["plugins", "list", "--json"], home);
    expect(JSON.parse(empty.stdout).plugins).toEqual([]);
  }, 20_000);

  it("scaffolds a plugin with plugins init and validates it immediately", () => {
    const home = makeHome();
    const pluginDir = path.join(home, "scaffolded");
    const created = runCli(
      [
        "plugins",
        "init",
        pluginDir,
        "--id",
        "example.cli-init",
        "--name",
        "CLI Init",
        "--with-hook",
        "--json",
      ],
      home
    );
    expect(created.status, created.stderr + created.stdout).toBe(0);
    expect(JSON.parse(created.stdout)).toMatchObject({
      ok: true,
      id: "example.cli-init",
    });
    const validated = runCli(["plugins", "validate", pluginDir, "--json"], home);
    expect(validated.status, validated.stderr + validated.stdout).toBe(0);
    expect(JSON.parse(validated.stdout)).toMatchObject({ ok: true });
  });

  it("fails validation for a tampered entry", () => {
    const home = makeHome();
    const pluginDir = writePlugin(path.join(home, "src"));
    fs.writeFileSync(path.join(pluginDir, "index.js"), "tampered\n");
    const result = runCli(["plugins", "validate", pluginDir, "--json"], home);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      code: "PLUGIN_INTEGRITY_MISMATCH",
    });
  });
});
