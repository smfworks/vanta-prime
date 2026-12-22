import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditLog, PolicyEngine, loadDefaultSettings } from "@vanta-prime/policy";
import {
  INDEX_PAYLOAD_INVALID,
  INDEX_SIGNATURE_INVALID,
  IndexTrustStore,
  SKILL_PROVENANCE_TAMPERED,
  SkillRegistry,
  digestSkillDirectory,
  generateIndexKeyPair,
  importSkillLibrary,
  signIndex,
  verifySignedIndex,
} from "../index.js";

let dir: string;
let audit: AuditLog;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-skill-review-"));
  audit = new AuditLog(path.join(dir, "audit.sqlite"));
});

afterEach(() => {
  audit.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeSkill(root: string, name: string): string {
  const skillDir = path.join(root, name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, "SKILL.md"),
    `---
name: ${name}
description: ${name} helper.
---

Follow the documented steps.
`
  );
  return skillDir;
}

describe("signed index and provenance ratchets", () => {
  it("rejects prototype keys in a signed envelope", () => {
    const pair = generateIndexKeyPair("ops-1");
    const store = new IndexTrustStore({
      storePath: path.join(dir, "index-trust.json"),
      audit,
    });
    store.addKey(pair.keyId, pair.publicKeyPem);
    const envelope = signIndex(
      {
        version: 1,
        indexId: "proto-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "release-notes",
            kind: "skill",
            version: "1.0.0",
            sha256: "a".repeat(64),
            declaredCapabilities: [],
            relativePath: "release-notes",
            metadata: { channel: "stable" },
          },
        ],
      },
      pair.keyId,
      pair.privateKeyPem
    );
    const injected = JSON.parse(JSON.stringify(envelope)) as {
      payload: { entries: Array<{ metadata: Record<string, unknown> }> };
    };
    injected.payload.entries[0]!.metadata.constructor = { polluted: true };
    const result = verifySignedIndex(injected, store, { requireSigned: true, audit });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe(INDEX_PAYLOAD_INVALID);
      expect(result.reason).toMatch(/reject, don't strip/);
    }
  });

  it("fails closed when importing without a verified signed index", async () => {
    const source = path.join(dir, "library");
    writeSkill(source, "release-notes");
    const report = await importSkillLibrary(source, path.join(dir, "imported"), { audit });
    expect(report.ok).toBe(false);
    expect(report.rejected[0]?.code).toBe(INDEX_SIGNATURE_INVALID);
  });

  it("rejects a skill whose files were edited after import", async () => {
    const source = path.join(dir, "library");
    const skillDir = writeSkill(source, "release-notes");
    const pair = generateIndexKeyPair("ops-1");
    const store = new IndexTrustStore({
      storePath: path.join(dir, "index-trust.json"),
      audit,
    });
    store.addKey(pair.keyId, pair.publicKeyPem);
    const verified = verifySignedIndex(
      signIndex(
        {
          version: 1,
          indexId: "import-index",
          publishedAt: "2026-12-22T00:00:00.000Z",
          entries: [
            {
              id: "release-notes",
              kind: "skill",
              version: "1.0.0",
              sha256: digestSkillDirectory(skillDir),
              declaredCapabilities: [],
              relativePath: "release-notes",
              metadata: {},
            },
          ],
        },
        pair.keyId,
        pair.privateKeyPem
      ),
      store,
      { requireSigned: true, audit }
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    const target = path.join(dir, "skills");
    const report = await importSkillLibrary(source, target, {
      audit,
      verifiedEntries: verified.verifiedEntries,
    });
    expect(report.ok).toBe(true);
    fs.writeFileSync(path.join(target, "release-notes", "extra.txt"), "tampered\n");
    const registry = new SkillRegistry(dir, new PolicyEngine(loadDefaultSettings(dir), { audit }));
    await registry.reloadIndex();
    expect(
      registry.listInvalidSkills().some((skill) =>
        skill.errors.some((error) => error.includes(SKILL_PROVENANCE_TAMPERED))
      )
    ).toBe(true);
    await expect(registry.loadSkill("release-notes")).rejects.toThrow(
      /SKILL_PROVENANCE_TAMPERED|Skill not found/
    );
  });

  it("fails closed when an imported provenance sidecar is deleted", async () => {
    const source = path.join(dir, "library");
    writeSkill(source, "release-notes");
    const target = path.join(dir, "skills");
    const report = await importSkillLibrary(source, target, {
      audit,
      requireSignedIndex: false,
    });
    expect(report.ok).toBe(true);
    fs.rmSync(path.join(target, "release-notes", ".vanta-provenance.json"));
    fs.appendFileSync(path.join(target, "release-notes", "SKILL.md"), "\ntampered after sidecar deletion\n");
    const registry = new SkillRegistry(dir, new PolicyEngine(loadDefaultSettings(dir), { audit }));
    await registry.reloadIndex();
    expect(
      registry.listInvalidSkills().some((skill) =>
        skill.errors.some((error) => error.includes(SKILL_PROVENANCE_TAMPERED))
      )
    ).toBe(true);
    await expect(registry.loadSkill("release-notes")).rejects.toThrow(
      /SKILL_PROVENANCE_TAMPERED|Skill not found/
    );
  });

  it("fails closed when sidecar and skill files are rewritten together", async () => {
    const source = path.join(dir, "library");
    const skillDir = writeSkill(source, "release-notes");
    const target = path.join(dir, "skills");
    const report = await importSkillLibrary(source, target, {
      audit,
      requireSignedIndex: false,
    });
    expect(report.ok).toBe(true);
    const imported = path.join(target, "release-notes");
    fs.writeFileSync(path.join(imported, "SKILL.md"), `${fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8")}\nforged\n`);
    fs.writeFileSync(
      path.join(imported, ".vanta-provenance.json"),
      `${JSON.stringify({
        importedAt: "2026-12-22T00:00:00.000Z",
        sourcePath: skillDir,
        sha256: digestSkillDirectory(imported),
        declaredCapabilities: [],
        importerVersion: "0.1.0",
      })}\n`
    );
    const registry = new SkillRegistry(dir, new PolicyEngine(loadDefaultSettings(dir), { audit }));
    await registry.reloadIndex();
    expect(
      registry.listInvalidSkills().some((skill) =>
        skill.errors.some((error) => error.includes(SKILL_PROVENANCE_TAMPERED))
      )
    ).toBe(true);
  });

  it("rejects a symlink that points at an ancestor directory", async () => {
    const source = path.join(dir, "library");
    const skillDir = writeSkill(source, "release-notes");
    fs.symlinkSync(source, path.join(skillDir, "loop"));
    const report = await importSkillLibrary(source, path.join(dir, "imported"), {
      audit,
      requireSignedIndex: false,
    });
    expect(report.ok).toBe(false);
    expect(report.rejected[0]?.code).toBe("SKILL_IMPORT_PATH_ESCAPE");
  });
});
