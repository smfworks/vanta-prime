import { describe, expect, it } from "vitest";
import {
  allowedToolsSummary,
  canEditSkill,
  defaultNewSkillMarkdown,
  extractSkillName,
  saveStatusMessage,
  shadowingLabel,
  validationBadge,
} from "../skillsUi.js";

describe("skills UI helpers", () => {
  it("summarizes allowed tools and shadowing", () => {
    expect(allowedToolsSummary([])).toBe("No tool allowlist");
    expect(allowedToolsSummary(["fs_read", "git_log"])).toBe("fs_read, git_log");
    expect(allowedToolsSummary(["a", "b", "c", "d"])).toBe("a, b, c +1");
    expect(shadowingLabel([])).toBe("");
    expect(
      shadowingLabel([
        { layer: "bundled", path: "bundled/shared/SKILL.md", description: "Bundled" },
        { layer: "user", path: "user/shared/SKILL.md", description: "User" },
      ])
    ).toBe("Shadows bundled, user");
  });

  it("builds a default draft and extracts the skill name", () => {
    const draft = defaultNewSkillMarkdown("release-notes");
    expect(extractSkillName(draft)).toBe("release-notes");
    expect(extractSkillName("no frontmatter")).toBe("");
  });

  it("maps validation and save status for the editor", () => {
    expect(validationBadge(null, true)).toEqual({
      label: "Validating…",
      tone: "warn",
    });
    expect(validationBadge({ ok: true, name: "ok", errors: [] }, false).label).toBe(
      "Valid"
    );
    expect(
      validationBadge({ ok: false, name: "bad", errors: ["nope"] }, false).tone
    ).toBe("block");
    expect(
      saveStatusMessage({
        saved: true,
        path: "skills/release-notes/SKILL.md",
        snapshotId: "abcdef123456",
      })
    ).toContain("Snapshots");
    expect(
      saveStatusMessage({
        saved: false,
        code: "SELF_MODIFY_UNVERIFIED",
        blockedReason: "missing ticket",
      })
    ).toContain("SELF_MODIFY_UNVERIFIED");
    expect(canEditSkill("workspace")).toBe(true);
    expect(canEditSkill("bundled")).toBe(false);
  });
});
