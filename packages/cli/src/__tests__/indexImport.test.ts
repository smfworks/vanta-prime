import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { digestSkillDirectory } from "@vanta-prime/skills";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const cliSrc = path.join(repoRoot, "packages/cli/src/bin.ts");
const homes: string[] = [];

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-index-"));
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

afterEach(() => {
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe("vanta index and skills import", () => {
  it("keygens, signs, verifies, and imports a SKILL.md library", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);

    const keygen = runCli(["index", "keygen", "--key-id", "ops-1", "--json"], home);
    expect(keygen.status).toBe(0);
    const keygenJson = JSON.parse(keygen.stdout) as {
      privateKeyPath: string;
      publicKeyPath: string;
    };

    const keys = runCli(["index", "keys", "--json"], home);
    expect(keys.status).toBe(0);
    expect(keys.stdout).toContain("ops-1");

    const artifact = path.join(home, "artifact.txt");
    fs.writeFileSync(artifact, "cli artifact\n");
    const payloadPath = path.join(home, "payload.json");
    const sha256 = crypto
      .createHash("sha256")
      .update(fs.readFileSync(artifact))
      .digest("hex");
    fs.writeFileSync(
      payloadPath,
      JSON.stringify(
        {
          version: 1,
          indexId: "cli-index",
          publishedAt: "2026-12-22T00:00:00.000Z",
          entries: [
            {
              id: "release-notes",
              kind: "skill",
              version: "1.0.0",
              sha256,
              declaredCapabilities: [],
              relativePath: "artifact.txt",
              metadata: {},
            },
          ],
        },
        null,
        2
      )
    );

    const signed = runCli(
      [
        "index",
        "sign",
        payloadPath,
        "--key-id",
        "ops-1",
        "--key",
        keygenJson.privateKeyPath,
        "--json",
      ],
      home
    );
    expect(signed.status).toBe(0);
    const envelopePath = path.join(home, "envelope.json");
    fs.writeFileSync(envelopePath, signed.stdout);

    const verified = runCli(
      [
        "index",
        "verify",
        envelopePath,
        "--require-signed",
        "--artifact",
        `release-notes=${artifact}`,
        "--json",
      ],
      home
    );
    expect(verified.status).toBe(0);
    expect(verified.stdout).toContain("INDEX_VERIFY_OK");

    const library = path.join(home, "library", "release-notes");
    fs.mkdirSync(library, { recursive: true });
    fs.writeFileSync(
      path.join(library, "SKILL.md"),
      `---
name: release-notes
description: Draft release notes.
---

Write a short summary.
`
    );
    const skillDigest = digestSkillDirectory(library);
    const importPayloadPath = path.join(home, "import-payload.json");
    fs.writeFileSync(
      importPayloadPath,
      JSON.stringify({
        version: 1,
        indexId: "cli-import-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "release-notes",
            kind: "skill",
            version: "1.0.0",
            sha256: skillDigest,
            declaredCapabilities: [],
            relativePath: "release-notes",
            metadata: {},
          },
        ],
      })
    );
    const signedImport = runCli(
      [
        "index",
        "sign",
        importPayloadPath,
        "--key-id",
        "ops-1",
        "--key",
        keygenJson.privateKeyPath,
        "--json",
      ],
      home
    );
    expect(signedImport.status).toBe(0);
    const importEnvelopePath = path.join(home, "import-envelope.json");
    fs.writeFileSync(importEnvelopePath, signedImport.stdout);
    const imported = runCli(
      [
        "skills",
        "import",
        path.join(home, "library"),
        "--index",
        importEnvelopePath,
        "--json",
      ],
      home
    );
    expect(imported.status).toBe(0);
    expect(
      fs.existsSync(path.join(home, "workspace", "skills", "release-notes", "SKILL.md"))
    ).toBe(true);
  });

  it("rejects an unsigned index envelope by default", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const envelopePath = path.join(home, "unsigned.json");
    fs.writeFileSync(
      envelopePath,
      JSON.stringify({
        version: 1,
        indexId: "unsigned-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [],
      })
    );
    const verified = runCli(["index", "verify", envelopePath, "--json"], home);
    expect(verified.status).not.toBe(0);
    expect(`${verified.stdout}\n${verified.stderr}`).toMatch(/INDEX_SIGNATURE_INVALID/);
  });
});
