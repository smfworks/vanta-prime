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
  SKILL_RESOURCE_MAX_BYTES,
  SkillRegistry,
  normalizeAllowedTools,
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

  it("normalizes allowed-tools from a space-separated string or a YAML list", () => {
    expect(normalizeAllowedTools("fs_read  git_log")).toEqual(["fs_read", "git_log"]);
    expect(normalizeAllowedTools(["fs_read", " git_log ", "fs_read"])).toEqual([
      "fs_read",
      "git_log",
    ]);
    expect(normalizeAllowedTools(undefined)).toEqual([]);

    const fromList = parseSkillMarkdown(`---
name: listed-tools
description: Uses a YAML list of tools.
allowed-tools:
  - fs_read
  - git_log
---

Read files, then inspect history.
`);
    expect(fromList.frontmatter["allowed-tools"]).toEqual(["fs_read", "git_log"]);
  });

  it("parses optional metadata.vanta extras without dropping other frontmatter", () => {
    const raw = `---
name: regulated-notes
description: Draft notes with optional Vanta metadata.
license: MIT
allowed-tools: fs_read
metadata:
  author: docs
  vanta:
    requestedCapabilities:
      - filesystem.readWorkspace
    agentScope: primary
    regulatory: exclude
---

Write the notes from workspace files.
`;
    const { frontmatter } = parseSkillMarkdown(raw);
    expect(frontmatter.name).toBe("regulated-notes");
    expect(frontmatter.license).toBe("MIT");
    expect(frontmatter.metadata?.author).toBe("docs");
    expect(frontmatter.metadata?.vanta).toEqual({
      requestedCapabilities: ["filesystem.readWorkspace"],
      agentScope: "primary",
      regulatory: "exclude",
    });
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

  it("indexes allowed-tools and metadata.vanta on skill summaries", async () => {
    fs.mkdirSync(path.join(dir, "skills", "regulated-notes", "references"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(dir, "skills", "regulated-notes", "SKILL.md"),
      `---
name: regulated-notes
description: Draft notes with optional Vanta metadata.
allowed-tools: fs_read git_log
metadata:
  vanta:
    requestedCapabilities:
      - filesystem.readWorkspace
    agentScope: primary
    regulatory: exclude
---

Write the notes from workspace files.
`
    );

    const { registry: reg } = registry();
    const summaries = await reg.reloadIndex();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      name: "regulated-notes",
      allowedTools: ["fs_read", "git_log"],
      vanta: {
        requestedCapabilities: ["filesystem.readWorkspace"],
        agentScope: "primary",
        regulatory: "exclude",
      },
    });
  });
});

describe("SkillRegistry.readSkillResource", () => {
  async function loadedRegistry() {
    const skillDir = path.join(dir, "skills", "release-notes");
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.mkdirSync(path.join(skillDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(skillDir, "assets"), { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), VALID);
    fs.writeFileSync(path.join(skillDir, "references", "guide.md"), "Follow the guide.");
    fs.writeFileSync(path.join(skillDir, "scripts", "collect.sh"), "echo collect\n");
    fs.writeFileSync(path.join(skillDir, "assets", "logo.txt"), "logo");
    const { registry: reg } = registry();
    await reg.reloadIndex();
    return { reg, skillDir };
  }

  it("reads a relative resource inside the skill folder", async () => {
    const { reg } = await loadedRegistry();
    const result = await reg.readSkillResource("release-notes", "references/guide.md");
    expect(result).toEqual({
      ok: true,
      skill: "release-notes",
      path: "references/guide.md",
      content: "Follow the guide.",
      bytes: Buffer.byteLength("Follow the guide.", "utf8"),
    });
  });

  it("returns a structured error for an unknown skill", async () => {
    const { reg } = await loadedRegistry();
    const result = await reg.readSkillResource("missing-skill", "references/guide.md");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("SKILL_NOT_FOUND");
  });

  it("rejects parent-directory traversal", async () => {
    const { reg } = await loadedRegistry();
    fs.writeFileSync(path.join(dir, "secret.txt"), "outside");
    const result = await reg.readSkillResource("release-notes", "../secret.txt");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("SKILL_RESOURCE_PATH_INVALID");
    expect(result.reason).toMatch(/traversal|\.\./i);
  });

  it("rejects absolute resource paths", async () => {
    const { reg } = await loadedRegistry();
    const result = await reg.readSkillResource(
      "release-notes",
      path.join(dir, "skills", "release-notes", "references", "guide.md")
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("SKILL_RESOURCE_PATH_INVALID");
    expect(result.reason).toMatch(/absolute/i);
  });

  it("rejects null bytes in the resource path", async () => {
    const { reg } = await loadedRegistry();
    const result = await reg.readSkillResource(
      "release-notes",
      "references/guide.md\0.txt"
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("SKILL_RESOURCE_PATH_INVALID");
    expect(result.reason).toMatch(/null/i);
  });

  it("rejects a symlink that resolves outside the skill directory", async () => {
    const { reg, skillDir } = await loadedRegistry();
    const outside = path.join(dir, "outside-secret.txt");
    fs.writeFileSync(outside, "escaped");
    fs.symlinkSync(outside, path.join(skillDir, "references", "escape.md"));

    const result = await reg.readSkillResource("release-notes", "references/escape.md");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("SKILL_RESOURCE_SYMLINK_ESCAPE");
  });

  it("allows a symlink that stays inside the skill directory", async () => {
    const { reg, skillDir } = await loadedRegistry();
    fs.symlinkSync(
      path.join(skillDir, "references", "guide.md"),
      path.join(skillDir, "references", "alias.md")
    );
    const result = await reg.readSkillResource("release-notes", "references/alias.md");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.content).toBe("Follow the guide.");
  });

  it("rejects resources larger than the byte size cap", async () => {
    const { reg, skillDir } = await loadedRegistry();
    fs.writeFileSync(
      path.join(skillDir, "assets", "huge.txt"),
      "x".repeat(SKILL_RESOURCE_MAX_BYTES + 1)
    );
    const result = await reg.readSkillResource("release-notes", "assets/huge.txt");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.code).toBe("SKILL_RESOURCE_TOO_LARGE");
  });
});
