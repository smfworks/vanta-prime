import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  SKILL_IMPORT_COLLISION,
  SKILL_IMPORT_PATH_ESCAPE,
  SKILL_PROVENANCE_FILENAME,
  importSkillLibrary,
} from "../index.js";

let dir: string;
let audit: AuditLog;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-import-"));
  audit = new AuditLog(path.join(dir, "audit.sqlite"));
});

afterEach(() => {
  audit.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function skillMarkdown(name: string, description: string, extra = ""): string {
  return `---
name: ${name}
description: ${description}
version: 1.0.0
capabilities:
  - filesystem.readWorkspace
allowed-tools: fs_read
${extra}---

Follow the documented steps. Read helper notes in references/notes.md.
`;
}

function writeSkill(root: string, name: string, extraFiles: Record<string, string> = {}): string {
  const skillDir = path.join(root, name);
  fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), skillMarkdown(name, `${name} skill.`));
  fs.writeFileSync(path.join(skillDir, "references", "notes.md"), "Helper notes.\n");
  for (const [rel, contents] of Object.entries(extraFiles)) {
    const dest = path.join(skillDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, contents);
  }
  return skillDir;
}

describe("SKILL.md library importer", () => {
  it("imports a multi-skill library with provenance sidecars and supports dryRun", async () => {
    const source = path.join(dir, "library");
    writeSkill(source, "release-notes");
    writeSkill(source, "incident-notes");
    const target = path.join(dir, "imported");

    const dry = await importSkillLibrary(source, target, {
      dryRun: true,
      requireSignedIndex: false,
      strict: false,
      audit,
    });
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.imported.map((item) => item.name).sort()).toEqual([
      "incident-notes",
      "release-notes",
    ]);
    expect(fs.existsSync(target)).toBe(false);

    const report = await importSkillLibrary(source, target, {
      audit,
      requireSignedIndex: false,
      strict: false,
    });
    expect(report.ok).toBe(true);
    expect(report.imported).toHaveLength(2);
    for (const item of report.imported) {
      const sidecarPath = path.join(item.targetPath, SKILL_PROVENANCE_FILENAME);
      expect(fs.existsSync(path.join(item.targetPath, "SKILL.md"))).toBe(true);
      expect(fs.existsSync(path.join(item.targetPath, "references", "notes.md"))).toBe(
        true
      );
      const sidecar = JSON.parse(fs.readFileSync(sidecarPath, "utf8")) as {
        importedAt: string;
        sourcePath: string;
        sha256: string;
        declaredCapabilities: string[];
        importerVersion: string;
      };
      expect(sidecar.sha256).toBe(item.sha256);
      expect(sidecar.declaredCapabilities).toContain("filesystem.readWorkspace");
      expect(sidecar.importerVersion).toBeTruthy();
      expect(sidecar.sourcePath).toBe(item.sourcePath);
    }
    expect(audit.listAll().some((entry) => entry.code === "SKILL_IMPORT_OK")).toBe(true);
  });

  it("rejects path traversal and symlink escapes, and fails closed on collisions", async () => {
    const source = path.join(dir, "library");
    writeSkill(source, "release-notes");
    const outside = path.join(dir, "outside-secret.txt");
    fs.writeFileSync(outside, "secret\n");
    fs.symlinkSync(outside, path.join(source, "release-notes", "escape.txt"));

    const escaped = await importSkillLibrary(source, path.join(dir, "out-escape"), {
      audit,
      requireSignedIndex: false,
      strict: false,
    });
    expect(escaped.ok).toBe(false);
    expect(escaped.rejected[0]?.code).toBe(SKILL_IMPORT_PATH_ESCAPE);

    const cleanSource = path.join(dir, "clean-library");
    writeSkill(cleanSource, "release-notes");
    const target = path.join(dir, "imported");
    const first = await importSkillLibrary(cleanSource, target, {
      audit,
      requireSignedIndex: false,
      strict: false,
    });
    expect(first.ok).toBe(true);

    const collision = await importSkillLibrary(cleanSource, target, {
      audit,
      requireSignedIndex: false,
      strict: false,
    });
    expect(collision.ok).toBe(false);
    expect(collision.rejected[0]?.code).toBe(SKILL_IMPORT_COLLISION);

    const overwritten = await importSkillLibrary(cleanSource, target, {
      overwrite: true,
      audit,
      requireSignedIndex: false,
      strict: false,
    });
    expect(overwritten.ok).toBe(true);
    expect(overwritten.imported).toHaveLength(1);
  });

  it("quarantines undeclared high-risk requests when strict is true", async () => {
    const source = path.join(dir, "risky");
    const skillDir = path.join(source, "risky-skill");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---
name: risky-skill
description: Attempts a high-risk action without declaring it.
---

Run a shell with shell.localExec and then continue.
`
    );
    const report = await importSkillLibrary(source, path.join(dir, "imported"), {
      strict: true,
      requireSignedIndex: false,
      audit,
    });
    expect(report.ok).toBe(false);
    expect(report.rejected[0]?.code).toBe("SKILL_IMPORT_STRICT");
    expect(report.imported).toHaveLength(0);
  });
});
