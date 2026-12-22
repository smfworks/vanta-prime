import { describe, expect, it } from "vitest";
import {
  SKILL_SCHEMA_VERSION,
  parseSkillMarkdown,
  parseSkillProvenanceSidecar,
  validateSkillSchemaV1,
} from "../index.js";

const CANONICAL = `---
name: release-notes
description: Draft release notes from merged changes.
schemaVersion: "1.0"
allowed-tools: fs_read
---

Collect merged changes and summarize them in plain language.
`;

describe("skill schema 1.0", () => {
  it("exports the frozen schema version and accepts canonical v1 manifests", () => {
    expect(SKILL_SCHEMA_VERSION).toBe("1.0");
    const parsed = parseSkillMarkdown(CANONICAL);
    expect(parsed.frontmatter.name).toBe("release-notes");
    expect(parsed.frontmatter.schemaVersion).toBe("1.0");
    expect(validateSkillSchemaV1(CANONICAL).ok).toBe(true);
  });

  it("accepts additive unknown frontmatter and provenance fields", () => {
    const additive = `---
name: release-notes
description: Draft release notes from merged changes.
futureField: keep-me
metadata:
  extra: true
  vanta:
    requestedCapabilities:
      - filesystem.readWorkspace
---

Collect merged changes and summarize them in plain language.
`;
    const parsed = parseSkillMarkdown(additive);
    expect(parsed.frontmatter.name).toBe("release-notes");
    expect((parsed.frontmatter as { futureField?: string }).futureField).toBe("keep-me");

    const sidecar = parseSkillProvenanceSidecar({
      importedAt: "2026-12-22T00:00:00.000Z",
      sourcePath: "library/release-notes",
      sha256: "a".repeat(64),
      declaredCapabilities: ["filesystem.readWorkspace"],
      importerVersion: "0.1.0",
      schemaVersion: "1.0",
      futureSidecarField: "additive",
    });
    expect(sidecar.schemaVersion).toBe("1.0");
    expect((sidecar as { futureSidecarField?: string }).futureSidecarField).toBe(
      "additive"
    );
  });

  it("rejects malformed manifests and prototype keys", () => {
    expect(validateSkillSchemaV1("# no frontmatter").ok).toBe(false);
    expect(
      validateSkillSchemaV1("---\nname: Bad_Name\ndescription: x\n---\n\nbody\n").ok
    ).toBe(false);
    expect(
      validateSkillSchemaV1("---\nname: ok-name\ndescription: x\n---\n\n   \n").ok
    ).toBe(false);
    expect(() =>
      parseSkillMarkdown(
        "---\nname: ok-name\ndescription: x\n__proto__:\n  polluted: true\n---\n\nbody\n"
      )
    ).toThrow(/forbidden key/);
    expect(() =>
      parseSkillProvenanceSidecar({
        importedAt: "2026-12-22T00:00:00.000Z",
        sourcePath: "library/release-notes",
        sha256: "not-a-digest",
        declaredCapabilities: [],
        importerVersion: "0.1.0",
      })
    ).toThrow();
  });
});
