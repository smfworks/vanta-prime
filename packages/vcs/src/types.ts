export const WORKTREE_ROOT_REL = ".vanta/worktrees";
export const WORKTREE_INDEX_REL = ".vanta/worktrees.json";

export type VcsAction =
  | "worktree.create"
  | "worktree.list"
  | "worktree.diff"
  | "worktree.commit"
  | "worktree.remove"
  | "worktree.apply"
  | "remotePush";

export interface WorktreeRecord {
  runId: string;
  path: string;
  branch: string;
  createdAt: string;
  headSha: string;
}

export interface VcsCommitPreview {
  sha: string;
  subject: string;
}

export interface VcsDiffPreview {
  runId: string;
  action: VcsAction;
  branch: string;
  worktreePath: string;
  status: string;
  diffStat: string;
  unifiedDiff: string;
  commits: VcsCommitPreview[];
  remote: string | null;
  ref: string | null;
  headSha: string;
  previewSha256: string;
}

export interface VcsApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
  capability: "vcs.local" | "vcs.remotePush";
  diffPreview: string;
  argsSha256: string;
}

export class VcsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "VcsError";
    this.code = code;
  }
}
