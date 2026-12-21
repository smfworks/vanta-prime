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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-skills-"));
  homes.push(home);
  return home;
}

function runCli(args: string[], home: string, extraEnv: NodeJS.ProcessEnv = {}): CliResult {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cliSrc, "--home", home, ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        VANTA_HOME: home,
        ...extraEnv,
      },
      timeout: 15_000,
    }
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function skillMarkdown(name: string, description: string, body = "Do the work."): string {
  return `---
name: ${name}
description: ${description}
allowed-tools: fs_read
metadata:
  vanta:
    agentScope: primary
---

${body}
`;
}

function writeSkill(root: string, name: string, contents: string): string {
  const skillDir = path.join(root, name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), contents);
  return skillDir;
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe("vanta skills validate", () => {
  it("passes for a valid skill in human and JSON modes", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const skillDir = writeSkill(
      path.join(home, "workspace", "skills"),
      "release-notes",
      skillMarkdown("release-notes", "Draft release notes from merged changes.")
    );

    const human = runCli(["skills", "validate", skillDir], home);
    expect(human.status, human.stderr + human.stdout).toBe(0);
    expect(human.stdout).toMatch(/PASS/);
    expect(human.stdout).toContain("release-notes");

    const json = runCli(["skills", "validate", skillDir, "--json"], home);
    expect(json.status, json.stderr + json.stdout).toBe(0);
    const payload = JSON.parse(json.stdout) as { ok: boolean; skills: Array<{ name: string }> };
    expect(payload.ok).toBe(true);
    expect(payload.skills[0]?.name).toBe("release-notes");
  }, 15_000);

  it("fails schema, name-mismatch, broken link, size, and secret violations", () => {
    const home = makeHome();
    const root = path.join(home, "skills-under-test");

    writeSkill(root, "broken-schema", "not a skill");
    writeSkill(
      root,
      "mismatch",
      skillMarkdown("release-notes", "Draft release notes from merged changes.")
    );
    writeSkill(
      root,
      "broken-link",
      skillMarkdown(
        "broken-link",
        "Has a missing reference.",
        "See [guide](references/missing.md)."
      )
    );
    writeSkill(
      root,
      "too-large",
      skillMarkdown("too-large", "Oversized skill.", "x".repeat(70_000))
    );
    writeSkill(
      root,
      "leaky-skill",
      skillMarkdown(
        "leaky-skill",
        "Contains a secret.",
        "Use sk-abcdefghijklmnopqrstuvwxyz1234 in requests."
      )
    );

    const human = runCli(["skills", "validate", root], home);
    expect(human.status).toBe(1);
    expect(human.stdout).toMatch(/FAIL/);
    expect(human.stdout).toContain("mismatch");
    expect(human.stdout).toMatch(/frontmatter|folder|link|size cap|secret/i);
    expect(human.stdout).not.toContain("sk-abcdefghijklmnopqrstuvwxyz1234");

    const json = runCli(["skills", "validate", root, "--json"], home);
    expect(json.status).toBe(1);
    const payload = JSON.parse(json.stdout) as {
      ok: boolean;
      invalidSkills: Array<{ name: string; errors: string[] }>;
    };
    expect(payload.ok).toBe(false);
    const names = payload.invalidSkills.map((entry) => entry.name).sort();
    expect(names).toEqual([
      "broken-link",
      "broken-schema",
      "leaky-skill",
      "mismatch",
      "too-large",
    ]);
    expect(JSON.stringify(payload)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz1234");
  }, 15_000);

  it("validates configured layered roots when no path is given", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeSkill(
      path.join(home, "workspace", "skills"),
      "release-notes",
      skillMarkdown("release-notes", "Draft release notes from merged changes.")
    );

    const result = runCli(["skills", "validate", "--json"], home);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      roots: Array<{ layer: string }>;
      skills: Array<{ name: string; layer: string }>;
    };
    expect(payload.ok).toBe(true);
    expect(payload.skills).toEqual([
      expect.objectContaining({ name: "release-notes", layer: "workspace" }),
    ]);
    expect(payload.roots.map((root) => root.layer)).toContain("workspace");
    expect(payload.roots.map((root) => root.layer)).toContain("user");
  }, 15_000);
});
