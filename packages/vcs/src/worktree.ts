import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sha256Hex } from "./canonical.js";
import { assertGitRepo, git } from "./git.js";
import {
  VcsError,
  WORKTREE_INDEX_REL,
  WORKTREE_RECORD_REFUSED,
  WORKTREE_ROOT_REL,
  WORKTREE_ROOT_UNSAFE,
  type WorktreeRecord,
  type WorktreeRefusal,
} from "./types.js";

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const SHA_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_GIT_META_BYTES = 64 * 1024;

export type WorktreeRefusalHandler = (refusal: WorktreeRefusal) => void;

interface RefusedRecord {
  runId?: string;
  reason: string;
}

interface WorktreeIndex {
  worktrees: WorktreeRecord[];
  refused: RefusedRecord[];
}

export function assertSafeRunId(runId: string): string {
  const trimmed = typeof runId === "string" ? runId.trim() : "";
  if (!RUN_ID_RE.test(trimmed)) {
    throw new VcsError(
      "INVALID_RUN_ID",
      "runId must be a short slug of letters, digits, dots, underscores, or hyphens."
    );
  }
  return trimmed;
}

export function worktreeRoot(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), WORKTREE_ROOT_REL);
}

export function worktreePathFor(workspaceRoot: string, runId: string): string {
  return path.join(worktreeRoot(workspaceRoot), assertSafeRunId(runId));
}

export function branchFor(runId: string): string {
  return `vanta/run-${assertSafeRunId(runId)}`;
}

function indexPath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), WORKTREE_INDEX_REL);
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
}

function realOrNull(target: string): string | null {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

/** Reads a small regular file without following a symlink at the leaf. */
function readSmallFile(file: string, maxBytes: number): string | null {
  const stats = lstatOrNull(file);
  if (!stats || !stats.isFile() || stats.size > maxBytes) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function readGitMeta(file: string): string | null {
  try {
    const content = readSmallFile(file, MAX_GIT_META_BYTES);
    return content === null ? null : content.replace(/[\r\n]+$/, "");
  } catch {
    return null;
  }
}

function readGitFile(file: string): string | null {
  const content = readGitMeta(file);
  if (!content || !content.startsWith("gitdir: ") || /[\r\n\0]/.test(content)) return null;
  return path.resolve(path.dirname(file), content.slice("gitdir: ".length));
}

/** Locates the common git directory of the repository that owns the workspace. */
function commonGitDir(workspaceRoot: string): string | null {
  let dir = realOrNull(workspaceRoot);
  while (dir) {
    const dotGit = path.join(dir, ".git");
    const stats = lstatOrNull(dotGit);
    if (stats) {
      const gitDir = stats.isFile() ? readGitFile(dotGit) : dotGit;
      if (!gitDir) return null;
      const common = readGitMeta(path.join(gitDir, "commondir"));
      return realOrNull(common ? path.resolve(gitDir, common) : gitDir);
    }
    const parent = path.dirname(dir);
    dir = parent === dir ? null : parent;
  }
  return null;
}

/**
 * A run worktree must be a linked worktree registered in this repository,
 * with matching links in both directions.
 */
function isRegisteredWorktree(workspaceRoot: string, target: string): boolean {
  const common = commonGitDir(workspaceRoot);
  const realTarget = realOrNull(target);
  if (!common || !realTarget) return false;
  const linkFile = path.join(realTarget, ".git");
  const adminLink = readGitFile(linkFile);
  const admin = adminLink ? realOrNull(adminLink) : null;
  if (!admin || path.dirname(admin) !== path.join(common, "worktrees")) return false;
  const backLink = readGitMeta(path.join(admin, "gitdir"));
  if (!backLink) return false;
  const resolved = path.resolve(admin, backLink);
  return path.basename(resolved) === ".git" && realOrNull(path.dirname(resolved)) === realTarget;
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function writeIndex(workspaceRoot: string, worktrees: WorktreeRecord[]): void {
  const file = indexPath(workspaceRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ worktrees }, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    fs.renameSync(temp, file);
  } catch (err: unknown) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}

function excludeVantaDir(workspaceRoot: string): void {
  const excludePath = path.join(workspaceRoot, ".git", "info", "exclude");
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  let current = "";
  try {
    current = fs.readFileSync(excludePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (!current.split(/\r?\n/).includes(".vanta/")) {
    const prefix = current.length === 0 || current.endsWith("\n") ? current : `${current}\n`;
    fs.writeFileSync(excludePath, `${prefix}.vanta/\n`);
  }
}

export class WorktreeManager {
  constructor(
    private readonly workspaceRoot: string,
    private readonly onRefusal?: WorktreeRefusalHandler
  ) {}

  list(): WorktreeRecord[] {
    return this.readIndex(true).worktrees;
  }

  get(runId: string): WorktreeRecord {
    const id = assertSafeRunId(runId);
    const index = this.readIndex(true);
    const record = index.worktrees.find((item) => item.runId === id);
    if (!record) {
      const refused = index.refused.find((item) => item.runId === id);
      if (refused) throw this.recordError(id, refused.reason);
      throw new VcsError("WORKTREE_NOT_FOUND", `Unknown worktree run '${id}'.`);
    }
    if (!lstatOrNull(record.path)) {
      throw new VcsError("WORKTREE_NOT_FOUND", `Worktree path for '${id}' is missing.`);
    }
    return record;
  }

  async create(runId: string): Promise<WorktreeRecord> {
    await assertGitRepo(this.workspaceRoot);
    const id = assertSafeRunId(runId);
    if (this.list().some((item) => item.runId === id)) {
      throw new VcsError("WORKTREE_EXISTS", `Worktree for run '${id}' already exists.`);
    }
    const dest = worktreePathFor(this.workspaceRoot, id);
    const branch = branchFor(id);
    if (lstatOrNull(dest)) {
      throw new VcsError("WORKTREE_EXISTS", `Worktree path for '${id}' already exists.`);
    }
    fs.mkdirSync(worktreeRoot(this.workspaceRoot), { recursive: true });
    this.assertSafeLayout();
    excludeVantaDir(this.workspaceRoot);
    await git(this.workspaceRoot, ["worktree", "add", "-b", branch, dest, "HEAD"]);
    this.assertTarget(id, dest);
    const headSha = (await git(dest, ["rev-parse", "HEAD"])).stdout.trim();
    const record: WorktreeRecord = {
      runId: id,
      path: dest,
      branch,
      createdAt: new Date().toISOString(),
      headSha,
    };
    const index = this.readIndex(false);
    index.worktrees.push(record);
    writeIndex(this.workspaceRoot, index.worktrees);
    return record;
  }

  async refresh(runId: string): Promise<WorktreeRecord> {
    const record = this.get(runId);
    const headSha = (await git(record.path, ["rev-parse", "HEAD"])).stdout.trim();
    const next = { ...record, headSha };
    const index = this.readIndex(false);
    writeIndex(
      this.workspaceRoot,
      index.worktrees.map((item) => (item.runId === record.runId ? next : item))
    );
    return next;
  }

  async remove(runId: string): Promise<WorktreeRecord> {
    const record = this.get(runId);
    const target = worktreePathFor(this.workspaceRoot, record.runId);
    const branch = branchFor(record.runId);
    try {
      await git(this.workspaceRoot, ["worktree", "remove", "--force", target]);
    } catch {
      this.assertSafeLayout();
      if (lstatOrNull(target)) {
        this.assertTarget(record.runId, target);
        fs.rmSync(target, { recursive: true, force: true });
      }
      await git(this.workspaceRoot, ["worktree", "prune"]);
    }
    try {
      await git(this.workspaceRoot, ["branch", "-D", branch]);
    } catch {
      // Branch may already be gone after a failed partial teardown.
    }
    await git(this.workspaceRoot, ["worktree", "prune"]);
    const index = this.readIndex(false);
    writeIndex(
      this.workspaceRoot,
      index.worktrees.filter((item) => item.runId !== record.runId)
    );
    return record;
  }

  async removeAll(): Promise<WorktreeRecord[]> {
    const removed: WorktreeRecord[] = [];
    for (const record of this.list()) {
      removed.push(await this.remove(record.runId));
    }
    return removed;
  }

  private unsafe(reason: string): never {
    this.onRefusal?.({ kind: "root", reason });
    throw new VcsError(WORKTREE_ROOT_UNSAFE, `Worktree layout refused: ${reason}.`);
  }

  private recordError(runId: string, reason: string): VcsError {
    return new VcsError(
      WORKTREE_RECORD_REFUSED,
      `Worktree record for '${runId}' refused: ${reason}.`
    );
  }

  /** Rejects symlinks or unexpected file types anywhere in the control layout. */
  private assertSafeLayout(): void {
    const root = worktreeRoot(this.workspaceRoot);
    const control = path.dirname(root);
    for (const dir of [control, root]) {
      const stats = lstatOrNull(dir);
      if (!stats) return;
      if (stats.isSymbolicLink()) this.unsafe("worktree root is a symlink");
      if (!stats.isDirectory()) this.unsafe("worktree root is not a directory");
      const realWorkspace = realOrNull(this.workspaceRoot);
      const real = realOrNull(dir);
      const expected =
        realWorkspace && path.join(realWorkspace, path.relative(path.resolve(this.workspaceRoot), dir));
      if (!real || !expected || real.toLowerCase() !== expected.toLowerCase()) {
        this.unsafe("worktree root resolves outside its expected location");
      }
      if (dir === control) {
        const index = lstatOrNull(indexPath(this.workspaceRoot));
        if (index?.isSymbolicLink()) this.unsafe("worktree index is a symlink");
        if (index && !index.isFile()) this.unsafe("worktree index is not a regular file");
      }
    }
  }

  /** Returns why an existing target is unusable, or null when it is a run worktree. */
  private targetProblem(target: string): string | null {
    const stats = lstatOrNull(target);
    if (!stats) return null;
    if (stats.isSymbolicLink()) return "worktree path is a symlink";
    if (!stats.isDirectory()) return "worktree path is not a directory";
    const real = realOrNull(target);
    const realRoot = realOrNull(worktreeRoot(this.workspaceRoot));
    if (!real || !realRoot || path.dirname(real) !== realRoot) {
      return "worktree path resolves outside the worktree root";
    }
    if (!isRegisteredWorktree(this.workspaceRoot, target)) {
      return "worktree path is not a registered worktree of this repository";
    }
    return null;
  }

  private assertTarget(runId: string, target: string): void {
    this.assertSafeLayout();
    const problem = lstatOrNull(target) ? this.targetProblem(target) : "worktree path is missing";
    if (problem) {
      this.onRefusal?.({ kind: "record", runId, reason: problem });
      throw this.recordError(runId, problem);
    }
  }

  private validate(raw: unknown): WorktreeRecord | RefusedRecord {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { reason: "record is not an object" };
    }
    const { runId, path: recordedPath, branch, createdAt, headSha } = raw as Record<string, unknown>;
    if (typeof runId !== "string" || !RUN_ID_RE.test(runId)) {
      return { reason: "run ID is invalid" };
    }
    if (typeof recordedPath !== "string" || !path.isAbsolute(recordedPath)) {
      return { runId, reason: "path is not absolute" };
    }
    if (recordedPath.split(/[\\/]+/).includes("..")) {
      return { runId, reason: "path contains traversal segments" };
    }
    const derived = worktreePathFor(this.workspaceRoot, runId);
    if (!samePath(recordedPath, derived)) {
      const realWorkspace = realOrNull(this.workspaceRoot);
      const canonical = realWorkspace ? worktreePathFor(realWorkspace, runId) : null;
      if (!canonical || !samePath(recordedPath, canonical)) {
        return { runId, reason: "path is outside the worktree root or differs from the derived path" };
      }
    }
    const derivedBranch = branchFor(runId);
    if (branch !== derivedBranch) {
      return { runId, reason: "branch differs from the derived branch" };
    }
    if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) {
      return { runId, reason: "createdAt is invalid" };
    }
    if (typeof headSha !== "string" || !SHA_RE.test(headSha)) {
      return { runId, reason: "headSha is invalid" };
    }
    const problem = this.targetProblem(derived);
    if (problem) return { runId, reason: problem };
    return { runId, path: derived, branch: derivedBranch, createdAt, headSha };
  }

  private readIndex(report: boolean): WorktreeIndex {
    this.assertSafeLayout();
    const index: WorktreeIndex = { worktrees: [], refused: [] };
    const refuse = (refusal: RefusedRecord, evidence: string): void => {
      index.refused.push(refusal);
      if (report) {
        this.onRefusal?.({ kind: "record", ...refusal, evidenceSha256: sha256Hex(evidence) });
      }
    };

    const file = indexPath(this.workspaceRoot);
    if (!lstatOrNull(file)) return index;
    const raw = readSmallFile(file, MAX_INDEX_BYTES);
    let entries: unknown;
    try {
      entries = raw === null ? undefined : (JSON.parse(raw) as { worktrees?: unknown } | null)?.worktrees;
    } catch {
      entries = undefined;
    }
    if (!Array.isArray(entries)) {
      refuse({ reason: "worktree index is malformed" }, raw ?? "");
      return index;
    }

    const seen = new Set<string>();
    for (const entry of entries) {
      const result = this.validate(entry);
      if ("reason" in result) {
        refuse(result, JSON.stringify(entry));
      } else if (seen.has(result.runId)) {
        refuse({ runId: result.runId, reason: "duplicate run ID" }, JSON.stringify(entry));
      } else {
        seen.add(result.runId);
        index.worktrees.push(result);
      }
    }
    return index;
  }
}
