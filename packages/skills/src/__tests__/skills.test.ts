import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  createSelfModifyTicket,
  hashSelfModifyArgs,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import {
  SkillRegistry,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  validateSkillContent,
  type SkillFrontmatter,
} from "../index.js";

const VALID = `---
name: release-notes
description: Draft release notes from merged changes.
allowed-tools: fs_read git_log
---

Collect merged changes and summarize them in plain language.
`;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-skills-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function skillTicket(frontmatter: SkillFrontmatter, body: string) {
  const args: Record<string, unknown> = {
    name: frontmatter.name,
    description: frontmatter.description,
    body,
  };
  return createSelfModifyTicket({
    argsSha256: hashSelfModifyArgs(args),
    proposalId: "proposal-skill-test",
  });
}

function registry(patch?: Parameters<typeof applySettingsPatch>[1]) {
  let settings = loadDefaultSettings(dir);
  if (patch) settings = applySettingsPatch(settings, patch, dir);
  const policy = new PolicyEngine(settings);
  return { registry: new SkillRegistry(dir, policy), policy };
}

describe("SKILL.md schema", () => {
  it("parses valid frontmatter and body", () => {
    const { frontmatter, body } = parseSkillMarkdown(VALID);
    expect(frontmatter.name).toBe("release-notes");
    expect(frontmatter["allowed-tools"]).toBe("fs_read git_log");
    expect(body).toContain("Collect merged changes");
  });

  it("rejects missing frontmatter, invalid names and empty bodies", () => {
    expect(() => parseSkillMarkdown("# no frontmatter")).toThrow(/frontmatter/);
    expect(() =>
      parseSkillMarkdown("---\nname: Bad_Name\ndescription: x\n---\n\nbody\n")
    ).toThrow();
    expect(() =>
      parseSkillMarkdown("---\nname: ok-name\ndescription: x\n---\n\n   \n")
    ).toThrow(/body/);
  });

  it("round-trips through serializeSkillMarkdown", () => {
    const fm: SkillFrontmatter = { name: "audit-draft", description: "Draft audit findings." };
    const raw = serializeSkillMarkdown(fm, "Steps here.");
    const parsed = parseSkillMarkdown(raw);
    expect(parsed.frontmatter).toEqual(fm);
    expect(parsed.body).toBe("Steps here.");
    expect(validateSkillContent(raw)).toEqual([]);
  });

  it("reports validation errors", () => {
    expect(validateSkillContent("bad").length).toBeGreaterThan(0);
  });
});

describe("SkillRegistry", () => {
  it("indexes only summarized skills and loads bodies on demand", async () => {
    fs.mkdirSync(path.join(dir, "skills", "release-notes"), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", "release-notes", "SKILL.md"), VALID);

    fs.mkdirSync(path.join(dir, "skills", "broken"), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", "broken", "SKILL.md"), "not a skill");

    fs.mkdirSync(path.join(dir, "skills", "mismatch"), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", "mismatch", "SKILL.md"), VALID);

    const { registry: reg } = registry();
    const summaries = await reg.reloadIndex();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      name: "release-notes",
      description: "Draft release notes from merged changes.",
      allowedTools: ["fs_read", "git_log"],
    });
    expect((summaries[0] as unknown as Record<string, unknown>).body).toBeUndefined();

    const loaded = await reg.loadSkill("release-notes");
    expect(loaded.body).toContain("Collect merged changes");
    await expect(reg.loadSkill("ghost")).rejects.toThrow(/not found/i);
  });

  it("blocks skill writes while skills.selfModify is OFF", async () => {
    const { registry: reg } = registry();
    const result = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter: { name: "new-skill", description: "A new skill." },
      body: "Do the thing.",
      regulatoryMode: false,
    });
    expect(result.saved).toBe(false);
    expect(result.blockedReason).toContain("skills.selfModify");
    expect(fs.existsSync(path.join(dir, "skills", "new-skill", "SKILL.md"))).toBe(false);
  });

  it("reports pending approval when the capability defaults to ask", async () => {
    const { registry: reg } = registry({
      capabilities: { "skills.selfModify": { enabled: true } },
    });
    const result = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter: { name: "new-skill", description: "A new skill." },
      body: "Do the thing.",
      regulatoryMode: false,
    });
    expect(result.saved).toBe(false);
    expect(result.blockedReason).toContain("Approve");
  });

  it("writes and hot-reloads a skill when skills.selfModify is allowed", async () => {
    const { registry: reg } = registry({
      capabilities: { "skills.selfModify": { enabled: true, approval: "allow" } },
    });
    const frontmatter = { name: "new-skill", description: "A new skill." };
    const body = "Do the thing.";
    const result = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter,
      body,
      regulatoryMode: false,
      verificationTicket: skillTicket(frontmatter, body),
    });
    expect(result.saved).toBe(true);
    expect(result.path).toBe(path.join("skills", "new-skill", "SKILL.md"));

    const file = path.join(dir, "skills", "new-skill", "SKILL.md");
    expect(fs.readFileSync(file, "utf8")).toContain("Do the thing.");

    const summaries = reg.listSummaries();
    expect(summaries.map((s) => s.name)).toContain("new-skill");
    const loaded = await reg.loadSkill("new-skill");
    expect(loaded.body).toBe("Do the thing.");
  });

  it("refuses symlinked skill and skills directories with skipPolicy", async () => {
    const { registry: reg } = registry();
    const outsideSkill = path.join(dir, "outside-skill");
    fs.mkdirSync(outsideSkill);
    fs.mkdirSync(path.join(dir, "skills"));
    fs.symlinkSync(outsideSkill, path.join(dir, "skills", "new-skill"));

    const skillFrontmatter = { name: "new-skill", description: "A new skill." };
    const skillBody = "Should stay inside the workspace.";
    const skillResult = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter: skillFrontmatter,
      body: skillBody,
      regulatoryMode: false,
      skipPolicy: true,
      verificationTicket: skillTicket(skillFrontmatter, skillBody),
    });
    expect(skillResult.saved).toBe(false);
    expect(skillResult.blockedReason).toMatch(/symlink/i);
    expect(fs.existsSync(path.join(outsideSkill, "SKILL.md"))).toBe(false);

    fs.rmSync(path.join(dir, "skills"), { recursive: true, force: true });
    const outsideSkills = path.join(dir, "outside-skills");
    fs.mkdirSync(outsideSkills);
    fs.symlinkSync(outsideSkills, path.join(dir, "skills"));

    const parentFrontmatter = { name: "another-skill", description: "Another skill." };
    const parentBody = "Should also stay inside.";
    const parentResult = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter: parentFrontmatter,
      body: parentBody,
      regulatoryMode: false,
      skipPolicy: true,
      verificationTicket: skillTicket(parentFrontmatter, parentBody),
    });
    expect(parentResult.saved).toBe(false);
    expect(parentResult.blockedReason).toMatch(/symlink/i);
    expect(fs.readdirSync(outsideSkills)).toEqual([]);
  });

  it("blocks unverified skill writes with SELF_MODIFY_UNVERIFIED", async () => {
    const { registry: reg, policy } = registry({
      capabilities: { "skills.selfModify": { enabled: true, approval: "allow" } },
    });
    const result = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter: { name: "new-skill", description: "A new skill." },
      body: "Do the thing.",
      regulatoryMode: false,
    });
    expect(result.saved).toBe(false);
    expect(result.code).toBe("SELF_MODIFY_UNVERIFIED");
    expect(fs.existsSync(path.join(dir, "skills", "new-skill", "SKILL.md"))).toBe(false);
    expect(
      policy.getAuditLog().tail(10).some((event) => event.code === "SELF_MODIFY_UNVERIFIED")
    ).toBe(true);
  });
});
