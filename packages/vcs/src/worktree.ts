import fs from "node:fs";
import path from "node:path";
import { assertGitRepo, git } from "./git.js";
import {
  VcsError,
  WORKTREE_INDEX_REL,
  WORKTREE_ROOT_REL,
  type WorktreeRecord,
} from "./types.js";

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

interface WorktreeIndex {
  worktrees: WorktreeRecord[];
}

export function assertSafeRunId(runId: string): string {
  const trimmed = runId.trim();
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

function readIndex(workspaceRoot: string): WorktreeIndex {
  try {
    const raw = fs.readFileSync(indexPath(workspaceRoot), "utf8");
    const parsed = JSON.parse(raw) as WorktreeIndex;
    if (!parsed || !Array.isArray(parsed.worktrees)) return { worktrees: [] };
    return { worktrees: parsed.worktrees };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { worktrees: [] };
    throw err;
  }
}

function writeIndex(workspaceRoot: string, index: WorktreeIndex): void {
  const file = indexPath(workspaceRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 });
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
  constructor(private readonly workspaceRoot: string) {}

  list(): WorktreeRecord[] {
    return readIndex(this.workspaceRoot).worktrees.slice();
  }

  get(runId: string): WorktreeRecord {
    const id = assertSafeRunId(runId);
    const record = this.list().find((item) => item.runId === id);
    if (!record) {
      throw new VcsError("WORKTREE_NOT_FOUND", `Unknown worktree run '${id}'.`);
    }
    if (!fs.existsSync(record.path)) {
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
    if (fs.existsSync(dest)) {
      throw new VcsError("WORKTREE_EXISTS", `Worktree path for '${id}' already exists.`);
    }
    fs.mkdirSync(worktreeRoot(this.workspaceRoot), { recursive: true });
    excludeVantaDir(this.workspaceRoot);
    await git(this.workspaceRoot, ["worktree", "add", "-b", branch, dest, "HEAD"]);
    const headSha = (await git(dest, ["rev-parse", "HEAD"])).stdout.trim();
    const record: WorktreeRecord = {
      runId: id,
      path: dest,
      branch,
      createdAt: new Date().toISOString(),
      headSha,
    };
    const index = readIndex(this.workspaceRoot);
    index.worktrees.push(record);
    writeIndex(this.workspaceRoot, index);
    return record;
  }

  async refresh(runId: string): Promise<WorktreeRecord> {
    const record = this.get(runId);
    const headSha = (await git(record.path, ["rev-parse", "HEAD"])).stdout.trim();
    const next = { ...record, headSha };
    const index = readIndex(this.workspaceRoot);
    index.worktrees = index.worktrees.map((item) =>
      item.runId === record.runId ? next : item
    );
    writeIndex(this.workspaceRoot, index);
    return next;
  }

  async remove(runId: string): Promise<WorktreeRecord> {
    const record = this.get(runId);
    try {
      await git(this.workspaceRoot, ["worktree", "remove", "--force", record.path]);
    } catch {
      fs.rmSync(record.path, { recursive: true, force: true });
      await git(this.workspaceRoot, ["worktree", "prune"]);
    }
    try {
      await git(this.workspaceRoot, ["branch", "-D", record.branch]);
    } catch {
      // Branch may already be gone after a failed partial teardown.
    }
    await git(this.workspaceRoot, ["worktree", "prune"]);
    const index = readIndex(this.workspaceRoot);
    index.worktrees = index.worktrees.filter((item) => item.runId !== record.runId);
    writeIndex(this.workspaceRoot, index);
    return record;
  }

  async removeAll(): Promise<WorktreeRecord[]> {
    const removed: WorktreeRecord[] = [];
    for (const record of this.list()) {
      removed.push(await this.remove(record.runId));
    }
    return removed;
  }
}
