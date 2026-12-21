import { describe, expect, it } from "vitest";
import { unifiedDiffPreview } from "../diff.js";

describe("unifiedDiffPreview", () => {
  it("renders a scoped skill change as a unified diff", () => {
    const diff = unifiedDiffPreview(
      "skills/foo/SKILL.md",
      "Read the notes and write a concise summary.\n",
      "Read the notes and write a concise summary with dated headings.\n"
    );
    expect(diff).toContain("--- a/skills/foo/SKILL.md");
    expect(diff).toContain("+++ b/skills/foo/SKILL.md");
    expect(diff).toContain("-Read the notes and write a concise summary.");
    expect(diff).toContain("+Read the notes and write a concise summary with dated headings.");
  });
});
