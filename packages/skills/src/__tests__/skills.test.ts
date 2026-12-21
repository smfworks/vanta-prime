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
import { SnapshotStore, restoreSnapshot } from "@vanta-prime/verify";
import {
  SKILL_MD_MAX_BYTES,
  SKILL_RESOURCE_MAX_BYTES,
  SkillRegistry,
  normalizeAllowedTools,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  validateSkillContent,
  validateSkillDirectory,
  validateSkillDraft,
  validateSkillMarkdown,
  type SkillFrontmatter,
  type SkillRegistryConfig,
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
      layer: "workspace",
    });
    expect((summaries[0] as unknown as Record<string, unknown>).body).toBeUndefined();
    expect(reg.listInvalidSkills().map((entry) => entry.name).sort()).toEqual([
      "broken",
      "mismatch",
    ]);

    const loaded = await reg.loadSkill("release-notes");
    expect(loaded.body).toContain("Collect merged changes");
    await expect(reg.loadSkill("ghost")).rejects.toThrow(/not found/i);
    await expect(reg.loadSkill("broken")).rejects.toThrow(/not found/i);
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

  it("returns skill content, resources, and invalid entries from getSkill", async () => {
    const skillDir = writeSkill(path.join(dir, "skills"), "release-notes", VALID);
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.writeFileSync(path.join(skillDir, "references", "guide.md"), "Follow the guide.");
    writeSkill(path.join(dir, "skills"), "broken", "not a skill");

    const { registry: reg } = registry();
    await reg.reloadIndex();
    const view = await reg.getSkill("release-notes");
    expect(view.raw).toContain("Collect merged changes");
    expect(view.layer).toBe("workspace");
    expect(view.resources).toContain("references/guide.md");
    expect(view.invalid).toBe(false);

    const invalid = await reg.getSkill("broken");
    expect(invalid.invalid).toBe(true);
    expect(invalid.errors.length).toBeGreaterThan(0);
    await expect(reg.getSkill("missing")).rejects.toThrow(/not found/i);
  });

  it("records a snapshot and audit evidence when a verified skill write succeeds", async () => {
    const settings = applySettingsPatch(
      loadDefaultSettings(dir),
      { capabilities: { "skills.selfModify": { enabled: true, approval: "allow" } } },
      dir
    );
    const policy = new PolicyEngine(settings);
    const snapshots = new SnapshotStore({
      workspaceRoot: dir,
      auditLog: policy.getAuditLog(),
    });
    const reg = new SkillRegistry(dir, policy, snapshots);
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
    expect(result.snapshotId).toBeTruthy();
    const listed = snapshots.listSnapshots();
    expect(listed[0]?.path).toBe(path.join("skills", "new-skill", "SKILL.md"));
    expect(listed[0]?.toolName).toBe("skill_write");
    expect(
      policy.getAuditLog().tail(20).some((event) => event.toolName === "skill_write")
    ).toBe(true);

    const restored = await restoreSnapshot(result.snapshotId!, {
      workspaceRoot: dir,
      auditLog: policy.getAuditLog(),
      sessionId: "s1",
      agentId: "primary",
    });
    expect(restored.restored).toBe(true);
    expect(fs.existsSync(path.join(dir, "skills", "new-skill", "SKILL.md"))).toBe(false);
  });

  it("rejects invalid or secret skill writes after the verification gate", async () => {
    const { registry: reg } = registry({
      capabilities: { "skills.selfModify": { enabled: true, approval: "allow" } },
    });
    const secretBody = "Use sk-abcdefghijklmnopqrstuvwxyz1234 in requests.";
    const frontmatter = { name: "leaky-skill", description: "Contains a secret." };
    const result = await reg.saveSkill({
      agentId: "primary",
      sessionId: "s1",
      frontmatter,
      body: secretBody,
      regulatoryMode: false,
      verificationTicket: skillTicket(frontmatter, secretBody),
    });
    expect(result.saved).toBe(false);
    expect(result.code).toBe("SKILL_VALIDATION_FAILED");
    expect(result.blockedReason).toMatch(/secret/i);
    expect(fs.existsSync(path.join(dir, "skills", "leaky-skill", "SKILL.md"))).toBe(false);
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

function skillMarkdown(name: string, description: string, body = "Do the work."): string {
  return `---
name: ${name}
description: ${description}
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

function layeredRegistry(roots: SkillRegistryConfig["roots"]) {
  const settings = loadDefaultSettings(dir);
  const policy = new PolicyEngine(settings);
  return new SkillRegistry({ workspaceRoot: dir, roots, watchDebounceMs: 50 }, policy);
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for skill registry reload");
}

describe("SkillRegistry layered discovery", () => {
  const registries: SkillRegistry[] = [];

  afterEach(() => {
    for (const registry of registries.splice(0)) {
      registry.close();
    }
  });

  it("applies bundled < user < workspace < agent precedence and records shadowing", async () => {
    const bundled = path.join(dir, "bundled-skills");
    const user = path.join(dir, "user-skills");
    const workspace = path.join(dir, "skills");
    const agent = path.join(dir, "agent-skills");
    writeSkill(bundled, "shared-skill", skillMarkdown("shared-skill", "Bundled copy."));
    writeSkill(user, "shared-skill", skillMarkdown("shared-skill", "User copy."));
    writeSkill(workspace, "shared-skill", skillMarkdown("shared-skill", "Workspace copy."));
    writeSkill(agent, "shared-skill", skillMarkdown("shared-skill", "Agent copy."));
    writeSkill(bundled, "bundled-only", skillMarkdown("bundled-only", "Only bundled."));

    const reg = layeredRegistry({ bundled, user, workspace, agent });
    registries.push(reg);
    const skills = await reg.reloadIndex();
    const shared = skills.find((skill) => skill.name === "shared-skill");
    expect(shared).toMatchObject({
      description: "Agent copy.",
      layer: "agent",
      rootDir: agent,
    });
    expect(shared?.shadowed.map((entry) => entry.layer)).toEqual([
      "bundled",
      "user",
      "workspace",
    ]);
    expect(reg.getShadowedSkills("shared-skill")).toHaveLength(3);
    expect(skills.find((skill) => skill.name === "bundled-only")?.layer).toBe("bundled");
    expect(reg.getDiscoverySnapshot().roots.map((root) => root.layer)).toEqual([
      "bundled",
      "user",
      "workspace",
      "agent",
    ]);
  });

  it("keeps a valid lower-precedence skill active when a higher layer is invalid", async () => {
    const workspace = path.join(dir, "skills");
    const agent = path.join(dir, "agent-skills");
    writeSkill(
      workspace,
      "shared-skill",
      skillMarkdown("shared-skill", "Valid workspace skill.")
    );
    writeSkill(agent, "shared-skill", "not a skill");

    const reg = layeredRegistry({ workspace, agent });
    registries.push(reg);
    await reg.reloadIndex();

    const active = reg.listSkills().find((skill) => skill.name === "shared-skill");
    expect(active).toMatchObject({
      description: "Valid workspace skill.",
      layer: "workspace",
    });
    expect(reg.listInvalidSkills()).toEqual([
      expect.objectContaining({
        name: "shared-skill",
        layer: "agent",
      }),
    ]);
    const loaded = await reg.loadSkill("shared-skill");
    expect(loaded.description).toBe("Valid workspace skill.");
  });

  it("lists invalid skills with structured errors and excludes them from loadSkill", async () => {
    const workspace = path.join(dir, "skills");
    writeSkill(workspace, "release-notes", VALID);
    writeSkill(workspace, "broken", "not a skill");
    writeSkill(workspace, "mismatch", VALID);
    const secretDir = writeSkill(
      workspace,
      "leaky-skill",
      skillMarkdown(
        "leaky-skill",
        "Contains a secret.",
        "Use sk-abcdefghijklmnopqrstuvwxyz1234 in requests."
      )
    );
    const linkedDir = writeSkill(
      workspace,
      "broken-link",
      skillMarkdown(
        "broken-link",
        "Has a missing reference.",
        "See [guide](references/missing.md)."
      )
    );
    fs.mkdirSync(path.join(linkedDir, "references"), { recursive: true });
    writeSkill(
      workspace,
      "too-large",
      skillMarkdown("too-large", "Oversized skill.", "x".repeat(SKILL_MD_MAX_BYTES))
    );

    const { registry: reg } = registry();
    registries.push(reg);
    await reg.reloadIndex();
    expect(reg.listSkills().map((skill) => skill.name)).toEqual(["release-notes"]);
    const invalid = Object.fromEntries(
      reg.listInvalidSkills().map((entry) => [entry.name, entry])
    );
    expect(invalid.broken?.errors.join(" ")).toMatch(/frontmatter/i);
    expect(invalid.mismatch?.errors.join(" ")).toMatch(/folder/i);
    expect(invalid["leaky-skill"]?.errors.join(" ")).toMatch(/secret/i);
    expect(invalid["broken-link"]?.errors.join(" ")).toMatch(/link/i);
    expect(invalid["too-large"]?.errors.join(" ")).toMatch(/size cap/i);
    expect(invalid["leaky-skill"]?.errors.join(" ")).not.toContain(
      "sk-abcdefghijklmnopqrstuvwxyz1234"
    );
    await expect(reg.loadSkill("leaky-skill")).rejects.toThrow(/not found/i);
    expect(secretDir).toContain("leaky-skill");
  });

  it("hot-reloads added, edited, and removed skills and tears down watchers", async () => {
    const { registry: reg } = registry();
    registries.push(reg);
    await reg.reloadIndex();
    const reloads: string[][] = [];
    reg.startWatching((snapshot) => {
      reloads.push(snapshot.skills.map((skill) => skill.name));
    });
    expect(reg.isWatching()).toBe(true);

    writeSkill(
      path.join(dir, "skills"),
      "release-notes",
      skillMarkdown("release-notes", "First draft.")
    );
    await waitFor(() => reg.listSkills().some((skill) => skill.name === "release-notes"));
    expect(reg.listSkills()[0]?.description).toBe("First draft.");

    writeSkill(
      path.join(dir, "skills"),
      "release-notes",
      skillMarkdown("release-notes", "Edited draft.")
    );
    await waitFor(() =>
      reg.listSkills().some((skill) => skill.description === "Edited draft.")
    );

    fs.rmSync(path.join(dir, "skills", "release-notes"), { recursive: true, force: true });
    await waitFor(() => reg.listSkills().length === 0);

    expect(reloads.length).toBeGreaterThan(0);
    reg.close();
    expect(reg.isWatching()).toBe(false);
  });

  it("does not throw when optional layered roots are missing", async () => {
    const reg = layeredRegistry({
      bundled: path.join(dir, "missing-bundled"),
      user: path.join(dir, "missing-user"),
      workspace: path.join(dir, "skills"),
      agent: path.join(dir, "missing-agent"),
    });
    registries.push(reg);
    await expect(reg.reloadIndex()).resolves.toEqual([]);
    expect(() => reg.startWatching()).not.toThrow();
    expect(reg.getRoots().filter((root) => !root.present).map((root) => root.layer)).toEqual(
      ["bundled", "user", "agent"]
    );
  });
});

describe("validateSkillDirectory", () => {
  it("accepts a valid skill with a resolving relative link", async () => {
    const skillDir = writeSkill(
      dir,
      "release-notes",
      skillMarkdown(
        "release-notes",
        "Draft release notes from merged changes.",
        "See [guide](references/guide.md)."
      )
    );
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.writeFileSync(path.join(skillDir, "references", "guide.md"), "Follow the guide.");
    const result = await validateSkillDirectory(skillDir);
    expect(result.ok).toBe(true);
  });

  it("validates draft content without writing and reports schema, name, and secret errors", async () => {
    const valid = await validateSkillDraft(VALID, "release-notes");
    expect(valid.ok).toBe(true);

    const mismatch = await validateSkillDraft(VALID, "other-name");
    expect(mismatch.ok).toBe(false);
    if (mismatch.ok) throw new Error("expected failure");
    expect(mismatch.errors.join(" ")).toMatch(/folder/i);

    const secret = await validateSkillDraft(
      skillMarkdown(
        "leaky-skill",
        "Contains a secret.",
        "Use sk-abcdefghijklmnopqrstuvwxyz1234 in requests."
      ),
      "leaky-skill"
    );
    expect(secret.ok).toBe(false);
    if (secret.ok) throw new Error("expected failure");
    expect(secret.errors.join(" ")).toMatch(/secret/i);
    expect(secret.errors.join(" ")).not.toContain("sk-abcdefghijklmnopqrstuvwxyz1234");

    const schema = validateSkillMarkdown("not a skill", "broken");
    expect(schema.ok).toBe(false);
  });

  it("rejects traversal in relative Markdown links", async () => {
    const skillDir = writeSkill(
      dir,
      "release-notes",
      skillMarkdown(
        "release-notes",
        "Draft release notes from merged changes.",
        "See [outside](../secret.md)."
      )
    );
    const result = await validateSkillDirectory(skillDir);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.errors.join(" ")).toMatch(/traversal|outside|invalid/i);
  });
});
