import fs from "node:fs/promises";
import path from "node:path";
import {
  enforceSelfModifyGate,
  hashSelfModifyArgs,
  stageAndCommitWithinRoot,
  type PolicyEngine,
  type SelfModifyTicket,
} from "@vanta-prime/policy";
import {
  SnapshotStore,
  readWorkspaceFileBytes,
} from "@vanta-prime/verify";
import {
  extractVantaMetadata,
  normalizeAllowedTools,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  type LoadedSkill,
  type SkillFrontmatter,
  type SkillMetadataValue,
  type SkillSummary,
} from "./schema.js";
import {
  readConfinedSkillResource,
  type SkillResourceReadResult,
} from "./resources.js";

export interface SaveSkillResult {
  saved: boolean;
  path?: string;
  blockedReason?: string;
  code?: string;
  snapshotId?: string;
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

  private readonly snapshots: SnapshotStore;

  constructor(
    workspaceRoot: string,
    private readonly policy: PolicyEngine,
    snapshots?: SnapshotStore
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.skillsRoot = path.resolve(this.workspaceRoot, "skills");
    this.snapshots =
      snapshots ??
      new SnapshotStore({
        workspaceRoot: this.workspaceRoot,
        auditLog: policy.getAuditLog(),
      });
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
          allowedTools: normalizeAllowedTools(frontmatter["allowed-tools"]),
          metadata: frontmatter.metadata as
            | Record<string, SkillMetadataValue>
            | undefined,
          vanta: extractVantaMetadata(
            frontmatter.metadata as Record<string, SkillMetadataValue> | undefined
          ),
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
   * Read a file confined to a loaded skill directory (`references/`,
   * `scripts/`, `assets/`, or another relative path under that skill root).
   * Fails closed on traversal, absolute paths, NUL bytes, oversized files,
   * and symlinks that resolve outside the skill's real directory.
   */
  async readSkillResource(
    name: string,
    relativePath: string
  ): Promise<SkillResourceReadResult> {
    const summary = this.summaries.get(name);
    if (!summary) {
      return {
        ok: false,
        code: "SKILL_NOT_FOUND",
        reason: `Skill not found: '${name}'`,
      };
    }
    return readConfinedSkillResource({
      skillName: name,
      skillDir: summary.dirPath,
      relativePath,
    });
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
    verificationTicket?: SelfModifyTicket;
    proposalArgs?: Record<string, unknown>;
    proposalId?: string;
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

    const proposalArgs =
      params.proposalArgs ?? skillProposalArgs(params.frontmatter, params.body);
    const gate = enforceSelfModifyGate({
      ticket: params.verificationTicket,
      argsSha256: hashSelfModifyArgs(proposalArgs),
      audit: this.policy.getAuditLog(),
      sessionId: params.sessionId,
      agentId: params.agentId,
      toolName: "skill_write",
    });
    if (!gate.ok) {
      return { saved: false, blockedReason: gate.reason, code: gate.code };
    }

    const beforeBytes = readWorkspaceFileBytes(this.workspaceRoot, relPath);
    const staged = await stageAndCommitWithinRoot(
      this.workspaceRoot,
      relPath,
      content
    );
    if (!staged.ok) {
      return { saved: false, blockedReason: staged.reason };
    }

    const snapshot = this.snapshots.takeSnapshot({
      path: relPath,
      beforeContent: beforeBytes,
      afterContent: content,
      sessionId: params.sessionId,
      agentId: params.agentId,
      toolName: "skill_write",
      proposalId: params.proposalId ?? gate.ticket.proposalId,
    });
    await this.reloadIndex();

    return { saved: true, path: relPath, snapshotId: snapshot.id };
  }
}

function skillProposalArgs(
  frontmatter: SkillFrontmatter,
  body: string
): Record<string, unknown> {
  const args: Record<string, unknown> = {
    name: frontmatter.name,
    description: frontmatter.description,
    body,
  };
  if (frontmatter.compatibility !== undefined) {
    args.compatibility = frontmatter.compatibility;
  }
  if (frontmatter["allowed-tools"] !== undefined) {
    args["allowed-tools"] = frontmatter["allowed-tools"];
  }
  if (frontmatter.metadata !== undefined) {
    args.metadata = frontmatter.metadata;
  }
  return args;
}
