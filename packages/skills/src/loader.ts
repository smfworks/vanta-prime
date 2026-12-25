import { ScopedRegistry } from "./scopedRegistry.js";
import fs from "node:fs/promises";
import fsSync, { type FSWatcher } from "node:fs";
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
  serializeSkillMarkdown,
  SKILL_LAYERS,
  type InvalidSkill,
  type LoadedSkill,
  type ShadowedSkill,
  type SkillDiscoverySnapshot,
  type SkillFrontmatter,
  type SkillLayer,
  type SkillMetadataValue,
  type SkillRootInfo,
  type SkillSummary,
  type SkillView,
  parseSkillProvenanceSidecar,
} from "./schema.js";
import {
  SKILL_PROVENANCE_FILENAME,
  digestSkillDirectory,
} from "./importLibrary.js";
import {
  defaultProvenanceLedgerPath,
  readProvenanceLedger,
} from "./provenanceLedger.js";
import {
  listConfinedSkillResources,
  readConfinedSkillResource,
  type SkillResourceReadResult,
} from "./resources.js";
import {
  validateSkillDirectory,
  validateSkillDraft,
  validateSkillMarkdown,
} from "./validate.js";

export const SKILL_PROVENANCE_TAMPERED = "SKILL_PROVENANCE_TAMPERED";

export class SkillLoadError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SkillLoadError";
    this.code = code;
  }
}

async function verifySkillProvenance(
  skillDir: string,
  workspaceRoot: string,
  skillName: string
): Promise<void> {
  const sidecarPath = path.join(skillDir, SKILL_PROVENANCE_FILENAME);
  let sidecarPresent = false;
  try {
    await fs.access(sidecarPath);
    sidecarPresent = true;
  } catch {
    sidecarPresent = false;
  }
  const ledger = readProvenanceLedger(defaultProvenanceLedgerPath(workspaceRoot));
  const entry = ledger.skills[skillName];
  if (!entry && !sidecarPresent) {
    return;
  }
  if (!entry) {
    throw new SkillLoadError(
      SKILL_PROVENANCE_TAMPERED,
      `SKILL_PROVENANCE_TAMPERED: imported skill '${skillName}' is missing a gateway provenance ledger entry.`
    );
  }
  const actual = digestSkillDirectory(skillDir);
  if (actual.toLowerCase() !== entry.sha256.toLowerCase()) {
    throw new SkillLoadError(
      SKILL_PROVENANCE_TAMPERED,
      `SKILL_PROVENANCE_TAMPERED: skill files in '${skillDir}' no longer match the gateway provenance ledger.`
    );
  }
}

export interface SaveSkillResult {
  saved: boolean;
  path?: string;
  blockedReason?: string;
  code?: string;
  snapshotId?: string;
}

export interface SkillRegistryRoots {
  bundled?: string;
  user?: string;
  workspace?: string;
  agent?: string;
}

export interface SkillRegistryConfig {
  workspaceRoot: string;
  roots?: SkillRegistryRoots;
  /** Debounce window for filesystem reload events. Defaults to 125ms. */
  watchDebounceMs?: number;
}

export type SkillReloadListener = (
  snapshot: SkillDiscoverySnapshot
) => void;

const DEFAULT_WATCH_DEBOUNCE_MS = 125;

export function resolveLayeredSkillRoots(input: {
  workspaceRoot: string;
  homeDir?: string;
  bundledSkillsDir?: string;
  userSkillsDir?: string;
  agentSkillsDir?: string;
}): SkillRegistryRoots {
  const roots: SkillRegistryRoots = {
    workspace: path.resolve(input.workspaceRoot, "skills"),
  };
  const bundled = input.bundledSkillsDir?.trim();
  if (bundled) roots.bundled = path.resolve(bundled);
  const user =
    input.userSkillsDir?.trim() ||
    (input.homeDir?.trim() ? path.join(path.resolve(input.homeDir), "skills") : "");
  if (user) roots.user = path.resolve(user);
  const agent = input.agentSkillsDir?.trim();
  if (agent) roots.agent = path.resolve(agent);
  return roots;
}

interface ResolvedRoot {
  layer: SkillLayer;
  path: string;
}

interface DiscoveredValidSkill {
  summary: SkillSummary;
}

/**
 * Disk-backed skill registry in the agentskills.io directory layout:
 * `<root>/<name>/SKILL.md` plus optional scripts/, references/, assets/.
 * Only name + description are indexed at startup (progressive disclosure);
 * the full body loads on demand.
 *
 * Layer precedence, lowest to highest: bundled < user < workspace < agent.
 * Constructing the registry with a workspace directory keeps the historical
 * single-root behavior and treats `<workspace>/skills` as the workspace layer.
 *
 * Invalid higher-precedence skills never replace a valid lower-precedence
 * skill of the same name. The invalid entry is listed in `invalidSkills`
 * and the valid lower-precedence skill stays active.
 */
export class SkillRegistry {
  scoped(allowed: (skill: SkillSummary) => boolean) {
    return new ScopedRegistry(this, allowed);
  }
  private readonly workspaceRoot: string;
  private readonly skillsRoot: string;
  private readonly roots: ResolvedRoot[];
  private readonly watchDebounceMs: number;
  private summaries = new Map<string, SkillSummary>();
  private invalidSkills: InvalidSkill[] = [];
  private rootInfos: SkillRootInfo[] = [];

  private readonly snapshots: SnapshotStore;
  private watchers: FSWatcher[] = [];
  private watchedPaths = new Set<string>();
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private reloadListeners = new Set<SkillReloadListener>();
  private watching = false;
  private reloadChain: Promise<void> = Promise.resolve();

  constructor(
    workspaceRootOrConfig: string | SkillRegistryConfig,
    private readonly policy: PolicyEngine,
    snapshots?: SnapshotStore
  ) {
    const config =
      typeof workspaceRootOrConfig === "string"
        ? { workspaceRoot: workspaceRootOrConfig }
        : workspaceRootOrConfig;
    this.workspaceRoot = path.resolve(config.workspaceRoot);
    const workspaceSkills = path.resolve(
      config.roots?.workspace ?? path.join(this.workspaceRoot, "skills")
    );
    this.skillsRoot = workspaceSkills;
    this.watchDebounceMs =
      typeof config.watchDebounceMs === "number" &&
      Number.isFinite(config.watchDebounceMs) &&
      config.watchDebounceMs >= 0
        ? config.watchDebounceMs
        : DEFAULT_WATCH_DEBOUNCE_MS;

    const configured: SkillRegistryRoots =
      typeof workspaceRootOrConfig === "string"
        ? { workspace: workspaceSkills }
        : {
            bundled: config.roots?.bundled,
            user: config.roots?.user,
            workspace: workspaceSkills,
            agent: config.roots?.agent,
          };

    this.roots = SKILL_LAYERS.flatMap((layer) => {
      const raw = configured[layer];
      if (!raw || !raw.trim()) return [];
      return [{ layer, path: path.resolve(raw) }];
    });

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

  getRoots(): SkillRootInfo[] {
    return this.rootInfos.map((root) => ({ ...root }));
  }

  async reloadIndex(): Promise<SkillSummary[]> {
    const discovered = new Map<string, DiscoveredValidSkill>();
    const invalid: InvalidSkill[] = [];
    const roots: SkillRootInfo[] = [];

    for (const root of this.roots) {
      if (root.layer === "workspace") {
        await fs.mkdir(root.path, { recursive: true });
      }

      let present = false;
      try {
        const stats = await fs.stat(root.path);
        present = stats.isDirectory();
      } catch {
        present = false;
      }
      roots.push({ layer: root.layer, path: root.path, present });
      if (!present) continue;

      let entries;
      try {
        entries = await fs.readdir(root.path, { withFileTypes: true });
      } catch {
        continue;
      }

      const directories = entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));

      for (const folderName of directories) {
        const skillDir = path.join(root.path, folderName);
        const skillFile = path.join(skillDir, "SKILL.md");
        try {
          await fs.access(skillFile);
        } catch {
          continue;
        }

        const validated = await validateSkillDirectory(skillDir);
        if (!validated.ok) {
          invalid.push({
            name: folderName,
            layer: root.layer,
            path: skillFile,
            errors: validated.errors,
          });
          continue;
        }
        try {
          await verifySkillProvenance(skillDir, this.workspaceRoot, validated.frontmatter.name);
        } catch (err: unknown) {
          invalid.push({
            name: folderName,
            layer: root.layer,
            path: skillFile,
            errors: [err instanceof Error ? err.message : "Provenance verification failed."],
          });
          this.policy.getAuditLog()?.append({
            sessionId: "skills",
            agentId: "loader",
            toolName: "skills.load",
            hookId: "skills.provenance",
            outcome: "block",
            code: SKILL_PROVENANCE_TAMPERED,
            reason:
              err instanceof Error ? err.message : "Provenance verification failed.",
          });
          continue;
        }

        const previous = discovered.get(validated.frontmatter.name);
        const shadowed: ShadowedSkill[] = previous
          ? [
              ...previous.summary.shadowed,
              {
                layer: previous.summary.layer,
                path: path.join(previous.summary.dirPath, "SKILL.md"),
                description: previous.summary.description,
              },
            ]
          : [];

        discovered.set(validated.frontmatter.name, {
          summary: {
            name: validated.frontmatter.name,
            description: validated.frontmatter.description,
            compatibility: validated.frontmatter.compatibility,
            allowedTools: normalizeAllowedTools(
              validated.frontmatter["allowed-tools"]
            ),
            metadata: validated.frontmatter.metadata as
              | Record<string, SkillMetadataValue>
              | undefined,
            vanta: extractVantaMetadata(
              validated.frontmatter.metadata as
                | Record<string, SkillMetadataValue>
                | undefined
            ),
            dirPath: skillDir,
            layer: root.layer,
            rootDir: root.path,
            shadowed,
          },
        });
      }
    }

    this.summaries = new Map(
      [...discovered.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, value]) => [name, value.summary])
    );
    this.invalidSkills = invalid.sort((a, b) => {
      const layerDelta =
        SKILL_LAYERS.indexOf(a.layer) - SKILL_LAYERS.indexOf(b.layer);
      if (layerDelta !== 0) return layerDelta;
      return a.name.localeCompare(b.name);
    });
    this.rootInfos = roots;

    if (this.watching) {
      this.attachWatchers();
    }

    return this.listSummaries();
  }

  listSummaries(): SkillSummary[] {
    return [...this.summaries.values()].map((summary) => ({
      ...summary,
      shadowed: summary.shadowed.map((entry) => ({ ...entry })),
    }));
  }

  listSkills(): SkillSummary[] {
    return this.listSummaries();
  }

  listInvalidSkills(): InvalidSkill[] {
    return this.invalidSkills.map((entry) => ({
      ...entry,
      errors: [...entry.errors],
    }));
  }

  getShadowedSkills(name?: string): ShadowedSkill[] {
    if (name) {
      return (this.summaries.get(name)?.shadowed ?? []).map((entry) => ({
        ...entry,
      }));
    }
    return this.listSummaries().flatMap((summary) => summary.shadowed);
  }

  getDiscoverySnapshot(): SkillDiscoverySnapshot {
    return {
      skills: this.listSkills(),
      invalidSkills: this.listInvalidSkills(),
      roots: this.getRoots(),
    };
  }

  async loadSkill(name: string): Promise<LoadedSkill> {
    const summary = this.summaries.get(name);
    if (!summary) {
      throw new Error(`Skill not found: '${name}'`);
    }
    const raw = await fs.readFile(path.join(summary.dirPath, "SKILL.md"), "utf8");
    const validated = await validateSkillDirectory(summary.dirPath);
    if (!validated.ok) {
      throw new Error(`Skill not found: '${name}'`);
    }
    try {
      await verifySkillProvenance(summary.dirPath, this.workspaceRoot, name);
    } catch (err: unknown) {
      this.policy.getAuditLog()?.append({
        sessionId: "skills",
        agentId: "loader",
        toolName: "skills.load",
        hookId: "skills.provenance",
        outcome: "block",
        code: SKILL_PROVENANCE_TAMPERED,
        reason: err instanceof Error ? err.message : "Provenance verification failed.",
      });
      throw err;
    }
    return { ...summary, body: validated.body, raw };
  }

  /**
   * Return the full SKILL.md plus layer metadata and confined resource listing
   * for an active or invalid skill. Invalid skills stay unloadable for the
   * model, but operators can still inspect them in the console.
   */
  async getSkill(name: string, layer?: SkillLayer): Promise<SkillView> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error("Skill name is required.");
    }

    const summary = this.summaries.get(trimmed);
    if (summary && (!layer || summary.layer === layer)) {
      const skillFile = path.join(summary.dirPath, "SKILL.md");
      const raw = await fs.readFile(skillFile, "utf8");
      const validated = await validateSkillDirectory(summary.dirPath);
      return {
        name: summary.name,
        description: summary.description,
        layer: summary.layer,
        path: skillFile,
        raw,
        body: validated.ok ? validated.body : "",
        allowedTools: [...summary.allowedTools],
        metadata: summary.metadata,
        vanta: summary.vanta,
        shadowed: summary.shadowed.map((entry) => ({ ...entry })),
        resources: await listConfinedSkillResources(summary.dirPath),
        invalid: !validated.ok,
        errors: validated.ok ? [] : validated.errors,
      };
    }

    const invalid = this.invalidSkills.find(
      (entry) => entry.name === trimmed && (!layer || entry.layer === layer)
    );
    if (!invalid) {
      throw new Error(`Skill not found: '${trimmed}'`);
    }

    let raw = "";
    try {
      raw = await fs.readFile(invalid.path, "utf8");
    } catch {
      raw = "";
    }
    const parsed = validateSkillMarkdown(raw, invalid.name);
    return {
      name: invalid.name,
      description: parsed.ok ? parsed.frontmatter.description : "",
      layer: invalid.layer,
      path: invalid.path,
      raw,
      body: parsed.ok ? parsed.body : "",
      allowedTools: parsed.ok
        ? normalizeAllowedTools(parsed.frontmatter["allowed-tools"])
        : [],
      metadata: parsed.ok
        ? (parsed.frontmatter.metadata as Record<string, SkillMetadataValue> | undefined)
        : undefined,
      vanta: parsed.ok
        ? extractVantaMetadata(
            parsed.frontmatter.metadata as
              | Record<string, SkillMetadataValue>
              | undefined
          )
        : undefined,
      shadowed: [],
      resources: await listConfinedSkillResources(path.dirname(invalid.path)),
      invalid: true,
      errors: [...invalid.errors],
    };
  }

  async validateDraft(name: string, content: string) {
    const folderName = name.trim();
    const existing = this.summaries.get(folderName);
    const skillDir =
      existing?.layer === "workspace"
        ? existing.dirPath
        : path.join(this.skillsRoot, folderName);
    return validateSkillDraft(content, folderName, skillDir);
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

  startWatching(onReload?: SkillReloadListener): void {
    if (onReload) this.reloadListeners.add(onReload);
    if (this.watching) {
      this.attachWatchers();
      return;
    }
    this.watching = true;
    this.attachWatchers();
  }

  stopWatching(): void {
    this.watching = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    this.closeWatchers();
  }

  close(): void {
    this.stopWatching();
    this.reloadListeners.clear();
  }

  isWatching(): boolean {
    return this.watching;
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
    /** When set, persist this SKILL.md text after validation instead of re-serializing. */
    raw?: string;
  }): Promise<SaveSkillResult> {
    const content =
      typeof params.raw === "string" && params.raw.length > 0
        ? params.raw.endsWith("\n")
          ? params.raw
          : `${params.raw}\n`
        : serializeSkillMarkdown(params.frontmatter, params.body);
    const skillFile = path.join(this.skillsRoot, params.frontmatter.name, "SKILL.md");
    const relPath = path.relative(this.workspaceRoot, skillFile);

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

    const markdownCheck = validateSkillMarkdown(content, params.frontmatter.name);
    if (!markdownCheck.ok) {
      return {
        saved: false,
        blockedReason: markdownCheck.errors.join(" "),
        code: "SKILL_VALIDATION_FAILED",
      };
    }
    const skillDir = path.join(this.skillsRoot, params.frontmatter.name);
    const draftCheck = await validateSkillDraft(
      content,
      params.frontmatter.name,
      skillDir
    );
    if (!draftCheck.ok) {
      return {
        saved: false,
        blockedReason: draftCheck.errors.join(" "),
        code: "SKILL_VALIDATION_FAILED",
      };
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

    return { saved: true, path: relPath.replaceAll(path.sep, "/"), snapshotId: snapshot.id };
  }

  private attachWatchers(): void {
    const nextPaths = new Set<string>();
    for (const root of this.roots) {
      if (fsSync.existsSync(root.path)) {
        nextPaths.add(root.path);
        continue;
      }
      const parent = path.dirname(root.path);
      if (fsSync.existsSync(parent)) {
        nextPaths.add(parent);
      }
    }

    for (const watched of [...this.watchedPaths]) {
      if (!nextPaths.has(watched)) {
        this.watchedPaths.delete(watched);
      }
    }

    this.closeWatchers();
    for (const target of nextPaths) {
      this.watchPath(target);
    }
  }

  private watchPath(target: string): void {
    try {
      const watcher = fsSync.watch(
        target,
        { recursive: true },
        () => {
          this.scheduleReload();
        }
      );
      watcher.on("error", () => {
        // Keep discovery running if a watcher fails.
      });
      watcher.unref();
      this.watchers.push(watcher);
      this.watchedPaths.add(target);
    } catch {
      // Missing or unwatchable optional roots must not throw.
    }
  }

  private scheduleReload(): void {
    if (!this.watching) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      this.reloadChain = this.reloadChain
        .then(async () => {
          if (!this.watching) return;
          await this.reloadIndex();
          const snapshot = this.getDiscoverySnapshot();
          for (const listener of this.reloadListeners) {
            listener(snapshot);
          }
        })
        .catch(() => {
          // Discovery errors must not crash the watcher loop.
        });
    }, this.watchDebounceMs);
    this.debounceTimer.unref?.();
  }

  private closeWatchers(): void {
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers = [];
    this.watchedPaths.clear();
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
