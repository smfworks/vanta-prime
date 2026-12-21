import { sha256Canonical } from "./canonical.js";
import { git } from "./git.js";
import type { VcsAction, VcsCommitPreview, VcsDiffPreview, WorktreeRecord } from "./types.js";

const MAX_DIFF_CHARS = 64 * 1024;

function truncate(text: string): string {
  if (text.length <= MAX_DIFF_CHARS) return text;
  return `${text.slice(0, MAX_DIFF_CHARS)}\n… diff truncated`;
}

function parseCommits(log: string): VcsCommitPreview[] {
  return log
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const space = line.indexOf(" ");
      if (space <= 0) return { sha: line, subject: "" };
      return { sha: line.slice(0, space), subject: line.slice(space + 1) };
    });
}

export function formatDiffPreview(preview: VcsDiffPreview): string {
  const commits =
    preview.commits.length === 0
      ? "(none)"
      : preview.commits.map((item) => `${item.sha} ${item.subject}`).join("\n");
  return [
    `runId: ${preview.runId}`,
    `action: ${preview.action}`,
    `branch: ${preview.branch}`,
    `head: ${preview.headSha}`,
    `remote: ${preview.remote ?? "(none)"}`,
    `ref: ${preview.ref ?? "(none)"}`,
    "",
    "status:",
    preview.status || "(clean)",
    "",
    "diff --stat:",
    preview.diffStat || "(no changes)",
    "",
    "commits:",
    commits,
    "",
    "unified diff:",
    preview.unifiedDiff || "(no textual diff)",
  ].join("\n");
}

export async function buildDiffPreview(input: {
  workspaceRoot: string;
  record: WorktreeRecord;
  action: VcsAction;
  remote?: string | null;
  ref?: string | null;
}): Promise<VcsDiffPreview> {
  const cwd = input.record.path;
  const status = (await git(cwd, ["status", "--porcelain=v1", "-b"])).stdout.trim();
  const diffStat = (await git(cwd, ["diff", "--stat", "HEAD"])).stdout.trim();
  const unstaged = (await git(cwd, ["diff", "HEAD"])).stdout;
  const staged = (await git(cwd, ["diff", "--cached"])).stdout;
  const unifiedDiff = truncate([staged, unstaged].filter((part) => part.trim()).join("\n"));
  const base = (
    await git(input.workspaceRoot, ["rev-parse", "--abbrev-ref", "HEAD"])
  ).stdout.trim();
  let commits: VcsCommitPreview[] = [];
  try {
    const log = (
      await git(cwd, ["log", "--oneline", `${base}..HEAD`])
    ).stdout;
    commits = parseCommits(log);
  } catch {
    commits = [];
  }
  const headSha = (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
  const preview: Omit<VcsDiffPreview, "previewSha256"> = {
    runId: input.record.runId,
    action: input.action,
    branch: input.record.branch,
    worktreePath: input.record.path,
    status,
    diffStat,
    unifiedDiff,
    commits,
    remote: input.remote ?? null,
    ref: input.ref ?? null,
    headSha,
  };
  return {
    ...preview,
    previewSha256: sha256Canonical(preview),
  };
}
