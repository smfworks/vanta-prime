import fs from "node:fs/promises";
import path from "node:path";
import { writeFileWithinRoot, type PolicyEngine } from "@vanta-prime/policy";
import {
  parseSkillMarkdown,
  serializeSkillMarkdown,
  type LoadedSkill,
  type SkillFrontmatter,
  type SkillSummary,
} from "./schema.js";

export interface SaveSkillResult {
  saved: boolean;
  path?: string;
  blockedReason?: string;
}

/**
 * Disk-backed skill registry in the agentskills.io directory layout:
 * workspace/skills/<name>/SKILL.md plus optional scripts/, references/, assets/.
 * Only name + description are indexed at startup (progressive disclosure);
 * the full body loads on demand.
 */
export class SkillRegistry {
  private readonly workspaceRoot: string;
  private readonly skillsRoot: string;
  private summaries = new Map<string, SkillSummary>();

  constructor(
    workspaceRoot: string,
    private readonly policy: PolicyEngine
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.skillsRoot = path.resolve(this.workspaceRoot, "skills");
  }

  get root(): string {
    return this.skillsRoot;
  }

  async reloadIndex(): Promise<SkillSummary[]> {
    this.summaries.clear();
    await fs.mkdir(this.skillsRoot, { recursive: true });

    const entries = await fs.readdir(this.skillsRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(this.skillsRoot, entry.name, "SKILL.md");
      try {
        const raw = await fs.readFile(skillFile, "utf8");
        const { frontmatter } = parseSkillMarkdown(raw);
        if (frontmatter.name !== entry.name) continue;

        this.summaries.set(frontmatter.name, {
          name: frontmatter.name,
          description: frontmatter.description,
          compatibility: frontmatter.compatibility,
          allowedTools: frontmatter["allowed-tools"]
            ? frontmatter["allowed-tools"].split(/\s+/).filter(Boolean)
            : [],
          dirPath: path.join(this.skillsRoot, entry.name),
        });
      } catch {
        // Ignore malformed or incomplete skill directories.
      }
    }

    return this.listSummaries();
  }

  listSummaries(): SkillSummary[] {
    return [...this.summaries.values()];
  }

  async loadSkill(name: string): Promise<LoadedSkill> {
    const summary = this.summaries.get(name);
    if (!summary) {
      throw new Error(`Skill not found: '${name}'`);
    }
    const raw = await fs.readFile(path.join(summary.dirPath, "SKILL.md"), "utf8");
    const { body } = parseSkillMarkdown(raw);
    return { ...summary, body, raw };
  }

  /**
   * Creates or refines a SKILL.md on disk. Gated by the policy engine's
   * skills.selfModify capability (OFF by default).
   */
  async saveSkill(params: {
    agentId: string;
    sessionId: string;
    frontmatter: SkillFrontmatter;
    body: string;
    regulatoryMode: boolean;
    /** Runtime already evaluated skill_write and any operator approval. */
    skipPolicy?: boolean;
  }): Promise<SaveSkillResult> {
    const content = serializeSkillMarkdown(params.frontmatter, params.body);
    const relPath = path.join("skills", params.frontmatter.name, "SKILL.md");

    if (!params.skipPolicy) {
      const verdict = await this.policy.evaluate({
        agentId: params.agentId,
        sessionId: params.sessionId,
        toolName: "skill_write",
        requiredCapability: "skills.selfModify",
        args: { path: relPath, name: params.frontmatter.name },
        backend: "local",
        regulatoryMode: params.regulatoryMode,
      });

      if (verdict.action === "block") {
        return {
          saved: false,
          blockedReason: verdict.blockedBy?.reason ?? "Blocked by policy",
        };
      }
      if (verdict.action === "require_approval") {
        return {
          saved: false,
          blockedReason:
            verdict.approval?.summary ?? "Operator approval required to save skill",
        };
      }
    }

    const saveResult = await writeFileWithinRoot(
      this.workspaceRoot,
      relPath,
      content,
      "replace"
    );
    if (!saveResult.ok) {
      return { saved: false, blockedReason: saveResult.reason };
    }
    await this.reloadIndex();

    return { saved: true, path: relPath };
  }
}
