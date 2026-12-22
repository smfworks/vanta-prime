import { describe, expect, it } from "vitest";
import { SKILL_SCHEMA_UNSUPPORTED, validateSkillSchemaV1 } from "../index.js";

describe("skill schema forward compatibility", () => {
  it("returns SKILL_SCHEMA_UNSUPPORTED for later schema versions", () => {
    for (const version of ["1.1", "2.0"]) {
      const result = validateSkillSchemaV1(`---
name: release-notes
description: Draft release notes from merged changes.
schemaVersion: "${version}"
---

Collect merged changes and summarize them in plain language.
`);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join(" ")).toContain(SKILL_SCHEMA_UNSUPPORTED);
      }
    }
  });
});
