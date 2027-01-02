export const WORKTREE_ROOT_REL = ".vanta/worktrees";
export const WORKTREE_INDEX_REL = ".vanta/worktrees.json";

export const WORKTREE_RECORD_REFUSED = "WORKTREE_RECORD_REFUSED";
export const WORKTREE_ROOT_UNSAFE = "WORKTREE_ROOT_UNSAFE";

/** Emitted when index content or the worktree layout fails validation. */
export interface WorktreeRefusal {
  kind: "record" | "root";
  /** Present only when the refused record carried a well-formed run ID. */
  runId?: string;
  reason: string;
  evidenceSha256?: string;
}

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
