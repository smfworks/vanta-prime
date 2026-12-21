import fs from "node:fs";
import path from "node:path";
import {
  effectiveMode,
  type AuditLog,
  type CapabilityKey,
  type PolicyEngine,
} from "@vanta-prime/policy";
import type { SnapshotStore } from "@vanta-prime/verify";
import { newVcsRunId, sha256Canonical } from "./canonical.js";
import { git } from "./git.js";
import { buildDiffPreview, formatDiffPreview } from "./preview.js";
import {
  VcsError,
  type VcsAction,
  type VcsApprovalRequest,
  type VcsDiffPreview,
  type WorktreeRecord,
} from "./types.js";
import { WorktreeManager, assertSafeRunId } from "./worktree.js";

export interface VcsServiceOptions {
  workspaceRoot: string;
  policy: PolicyEngine;
  audit: AuditLog;
  snapshots?: SnapshotStore;
  isLockdownActive?: () => boolean;
  requestApproval?: (request: VcsApprovalRequest) => Promise<boolean>;
}

export interface VcsCallContext {
  sessionId?: string;
  agentId?: string;
}

const MUTATING_LOCAL: ReadonlySet<VcsAction> = new Set([
  "worktree.create",
  "worktree.commit",
  "worktree.remove",
  "worktree.apply",
]);

function auditVcs(
  audit: AuditLog,
  input: {
    sessionId: string;
    agentId: string;
    toolName: string;
    outcome: "allow" | "block";
    code: string;
    reason?: string;
    evidenceSha256?: string;
  }
): void {
  audit.append({
    sessionId: input.sessionId,
    agentId: input.agentId,
    toolName: input.toolName,
    hookId: "vcs",
    outcome: input.outcome,
    code: input.code,
    reason: input.reason,
    evidenceSha256: input.evidenceSha256,
  });
}

export class VcsService {
  private readonly workspaceRoot: string;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditLog;
  private readonly snapshots?: SnapshotStore;
  private readonly isLockdownActive: () => boolean;
  private readonly requestApproval?: VcsServiceOptions["requestApproval"];
  private readonly worktrees: WorktreeManager;

  constructor(options: VcsServiceOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.policy = options.policy;
    this.audit = options.audit;
    this.snapshots = options.snapshots;
    this.isLockdownActive = options.isLockdownActive ?? (() => false);
    this.requestApproval = options.requestApproval;
    this.worktrees = new WorktreeManager(this.workspaceRoot);
  }

  list(ctxInput: VcsCallContext = {}): WorktreeRecord[] {
    const ctx = this.context(ctxInput);
    if (effectiveMode(this.policy.getSettings(), "vcs.local") === "deny") {
      throw new VcsError(
        "CAPABILITY_DISABLED",
        "Capability 'vcs.local' is OFF by default. Enable it in Security Settings to list worktrees."
      );
    }
    void ctx;
    return this.worktrees.list();
  }

  async create(
    input: { runId?: string } & VcsCallContext = {}
  ): Promise<WorktreeRecord> {
    const ctx = this.context(input);
    this.assertNotLockdown("worktree.create", ctx);
    await this.authorize("vcs.local", "vcs.worktree.create", { runId: input.runId }, ctx);
    const runId = input.runId ? assertSafeRunId(input.runId) : newVcsRunId();
    if (this.needsApproval("vcs.local", "worktree.create")) {
      await this.approveLocal(
        "worktree.create",
        { runId },
        `Create isolated git worktree for run ${runId}`,
        ctx
      );
    }
    const record = await this.worktrees.create(runId);
    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.worktree.create",
      outcome: "allow",
      code: "VCS_WORKTREE_CREATED",
      reason: `${record.runId} ${record.branch}`,
      evidenceSha256: record.headSha.length === 40 || record.headSha.length === 64
        ? sha256Canonical({ runId: record.runId, headSha: record.headSha })
        : undefined,
    });
    return record;
  }

  async diff(
    input: { runId: string; remote?: string; ref?: string } & VcsCallContext
  ): Promise<VcsDiffPreview> {
    const ctx = this.context(input);
    await this.authorize(
      "vcs.local",
      "vcs.worktree.diff",
      { runId: input.runId },
      ctx
    );
    const record = this.worktrees.get(input.runId);
    return buildDiffPreview({
      workspaceRoot: this.workspaceRoot,
      record,
      action: "worktree.diff",
      remote: input.remote ?? null,
      ref: input.ref ?? null,
    });
  }

  async commit(
    input: {
      runId: string;
      message: string;
      paths?: string[];
    } & VcsCallContext
  ): Promise<{ record: WorktreeRecord; preview: VcsDiffPreview; commitSha: string }> {
    const ctx = this.context(input);
    this.assertNotLockdown("worktree.commit", ctx);
    const message = input.message.trim();
    if (!message) {
      throw new VcsError("INVALID_COMMIT", "Commit message is required.");
    }
    await this.authorize(
      "vcs.local",
      "vcs.worktree.commit",
      { runId: input.runId, message, paths: input.paths ?? [] },
      ctx
    );
    const record = this.worktrees.get(input.runId);
    const preview = await buildDiffPreview({
      workspaceRoot: this.workspaceRoot,
      record,
      action: "worktree.commit",
    });
    const args = this.bindArgs("worktree.commit", preview, {
      message,
      paths: input.paths ?? [],
    });
    if (this.needsApproval("vcs.local", "worktree.commit")) {
      await this.approveBound(
        "vcs.local",
        "vcs.worktree.commit",
        args,
        preview,
        `Commit isolated worktree ${record.runId}`,
        ctx,
        async () =>
          buildDiffPreview({
            workspaceRoot: this.workspaceRoot,
            record: this.worktrees.get(record.runId),
            action: "worktree.commit",
          })
      );
    }
    if (input.paths && input.paths.length > 0) {
      for (const rel of input.paths) {
        this.assertWorktreePath(record, rel);
      }
      await git(record.path, ["add", "--", ...input.paths]);
    } else {
      await git(record.path, ["add", "-A"]);
    }
    await git(record.path, ["commit", "-m", message]);
    const refreshed = await this.worktrees.refresh(record.runId);
    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.worktree.commit",
      outcome: "allow",
      code: "VCS_COMMIT",
      reason: `${record.runId} ${message}`,
      evidenceSha256: sha256Canonical({
        runId: record.runId,
        headSha: refreshed.headSha,
        previewSha256: preview.previewSha256,
      }),
    });
    return { record: refreshed, preview, commitSha: refreshed.headSha };
  }

  async applyBack(
    input: { runId: string } & VcsCallContext
  ): Promise<{ record: WorktreeRecord; preview: VcsDiffPreview; snapshotId?: string }> {
    const ctx = this.context(input);
    this.assertNotLockdown("worktree.apply", ctx);
    await this.authorize(
      "vcs.local",
      "vcs.worktree.apply",
      { runId: input.runId },
      ctx
    );
    const record = this.worktrees.get(input.runId);
    const preview = await buildDiffPreview({
      workspaceRoot: this.workspaceRoot,
      record,
      action: "worktree.apply",
    });
    const args = this.bindArgs("worktree.apply", preview, {});
    if (this.needsApproval("vcs.local", "worktree.apply")) {
      await this.approveBound(
        "vcs.local",
        "vcs.worktree.apply",
        args,
        preview,
        `Apply worktree ${record.runId} back to the primary checkout`,
        ctx,
        async () =>
          buildDiffPreview({
            workspaceRoot: this.workspaceRoot,
            record: this.worktrees.get(record.runId),
            action: "worktree.apply",
          })
      );
    }
    const snapshot = this.snapshots?.takeWorkspaceCheckpoint({
      sessionId: ctx.sessionId,
      agentId: ctx.agentId,
      label: `pre-apply-${record.runId}`,
    });
    const primaryBranch = (
      await git(this.workspaceRoot, ["rev-parse", "--abbrev-ref", "HEAD"])
    ).stdout.trim();
    await git(this.workspaceRoot, ["merge", "--ff-only", record.branch]);
    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.worktree.apply",
      outcome: "allow",
      code: "VCS_COMMIT",
      reason: `Applied ${record.branch} onto ${primaryBranch}`,
      evidenceSha256: preview.previewSha256,
    });
    return { record, preview, snapshotId: snapshot?.id };
  }

  async remove(
    input: { runId: string; automated?: boolean } & VcsCallContext
  ): Promise<WorktreeRecord> {
    const ctx = this.context(input);
    if (!input.automated) {
      this.assertNotLockdown("worktree.remove", ctx);
      await this.authorize(
        "vcs.local",
        "vcs.worktree.remove",
        { runId: input.runId },
        ctx
      );
      if (this.needsApproval("vcs.local", "worktree.remove")) {
        await this.approveLocal(
          "worktree.remove",
          { runId: input.runId },
          `Remove isolated git worktree ${input.runId}`,
          ctx
        );
      }
    }
    const record = await this.worktrees.remove(input.runId);
    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.worktree.remove",
      outcome: "allow",
      code: "VCS_WORKTREE_REMOVED",
      reason: record.runId,
    });
    return record;
  }

  async remotePush(
    input: { runId: string; remote?: string; ref?: string } & VcsCallContext
  ): Promise<{ preview: VcsDiffPreview; remote: string; ref: string }> {
    const ctx = this.context(input);
    const remote = (input.remote ?? "origin").trim() || "origin";
    const record = this.safeRecord(input.runId, ctx, remote, input.ref);
    const ref = (input.ref ?? record.branch).trim() || record.branch;

    if (this.isLockdownActive()) {
      this.blockPush(ctx, record.runId, "INTEGRITY_LOCKDOWN");
    }

    try {
      await this.authorize(
        "vcs.remotePush",
        "vcs.remotePush",
        { runId: record.runId, remote, ref },
        ctx,
        { approvalSatisfied: false }
      );
    } catch (err: unknown) {
      this.blockPush(
        ctx,
        record.runId,
        err instanceof Error ? err.message : "capability denied"
      );
    }

    const preview = await buildDiffPreview({
      workspaceRoot: this.workspaceRoot,
      record,
      action: "remotePush",
      remote,
      ref,
    });
    const args = this.bindArgs("remotePush", preview, { remote, ref });
    const argsSha256 = sha256Canonical(args);

    if (!this.requestApproval) {
      this.blockPush(ctx, record.runId, "approval broker unavailable");
    }
    const approved = await this.requestApproval!({
      toolName: "vcs.remotePush",
      args: { ...args, argsSha256 },
      summary: `Push ${record.branch} to ${remote} ${ref}`,
      riskLevel: "high",
      capability: "vcs.remotePush",
      diffPreview: formatDiffPreview(preview),
      argsSha256,
    });
    if (!approved) {
      this.blockPush(ctx, record.runId, "operator denied or approval missing");
    }

    const latest = await buildDiffPreview({
      workspaceRoot: this.workspaceRoot,
      record: this.worktrees.get(record.runId),
      action: "remotePush",
      remote,
      ref,
    });
    const latestArgs = this.bindArgs("remotePush", latest, { remote, ref });
    const latestSha = sha256Canonical(latestArgs);
    if (latestSha !== argsSha256 || latest.previewSha256 !== preview.previewSha256) {
      this.blockPush(ctx, record.runId, "approved preview no longer matches the worktree");
    }

    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.remotePush",
      outcome: "allow",
      code: "VCS_PUSH_APPROVED",
      reason: `${record.runId} ${remote} ${ref}`,
      evidenceSha256: argsSha256,
    });

    await git(record.path, ["push", remote, `HEAD:${ref}`], 60_000);
    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.remotePush",
      outcome: "allow",
      code: "VCS_PUSH_DONE",
      reason: `${record.runId} ${remote} ${ref}`,
      evidenceSha256: latest.previewSha256,
    });
    return { preview: latest, remote, ref };
  }

  async teardownAll(ctx: VcsCallContext = {}): Promise<void> {
    const call = this.context(ctx);
    for (const record of this.worktrees.list()) {
      try {
        await this.worktrees.remove(record.runId);
        auditVcs(this.audit, {
          ...call,
          toolName: "vcs.worktree.remove",
          outcome: "allow",
          code: "VCS_WORKTREE_REMOVED",
          reason: record.runId,
        });
      } catch {
        // Best-effort cleanup on gateway shutdown.
      }
    }
  }

  private context(input: VcsCallContext): { sessionId: string; agentId: string } {
    return {
      sessionId: input.sessionId ?? "vcs",
      agentId: input.agentId ?? "operator",
    };
  }

  private needsApproval(capability: CapabilityKey, action: VcsAction): boolean {
    if (capability === "vcs.remotePush") return true;
    if (!MUTATING_LOCAL.has(action) && action !== "worktree.diff" && action !== "worktree.list") {
      return false;
    }
    if (action === "worktree.diff" || action === "worktree.list") return false;
    return effectiveMode(this.policy.getSettings(), capability) === "ask";
  }

  private assertNotLockdown(
    action: VcsAction,
    ctx: { sessionId: string; agentId: string }
  ): void {
    if (!this.isLockdownActive()) return;
    if (action === "remotePush") {
      this.blockPush(ctx, "unknown", "INTEGRITY_LOCKDOWN");
    }
    throw new VcsError(
      "INTEGRITY_LOCKDOWN",
      "INTEGRITY_LOCKDOWN: mutating VCS operations are blocked."
    );
  }

  private async authorize(
    capability: CapabilityKey,
    toolName: string,
    args: Record<string, unknown>,
    ctx: { sessionId: string; agentId: string },
    options: { approvalSatisfied?: boolean } = {}
  ): Promise<void> {
    const verdict = await this.policy.evaluate(
      {
        agentId: ctx.agentId,
        sessionId: ctx.sessionId,
        toolName,
        requiredCapability: capability,
        args,
        backend: "local",
        regulatoryMode: this.policy.getSettings().regulatory.enabled,
      },
      { approvalSatisfied: options.approvalSatisfied ?? capability !== "vcs.remotePush" }
    );
    if (verdict.action === "block") {
      throw new VcsError(
        verdict.blockedBy?.code ?? "CAPABILITY_DENIED",
        verdict.blockedBy?.reason ?? `Capability '${capability}' denied.`
      );
    }
    if (verdict.action === "require_approval" && capability === "vcs.remotePush") {
      return;
    }
    if (verdict.action === "require_approval" && capability !== "vcs.remotePush") {
      return;
    }
  }

  private bindArgs(
    action: VcsAction,
    preview: VcsDiffPreview,
    extra: Record<string, unknown>
  ): Record<string, unknown> {
    return {
      action,
      runId: preview.runId,
      branch: preview.branch,
      headSha: preview.headSha,
      previewSha256: preview.previewSha256,
      remote: preview.remote,
      ref: preview.ref,
      ...extra,
    };
  }

  private async approveLocal(
    action: VcsAction,
    args: Record<string, unknown>,
    summary: string,
    ctx: { sessionId: string; agentId: string }
  ): Promise<void> {
    if (!this.requestApproval) {
      throw new VcsError("APPROVAL_REQUIRED", "Operator approval is required.");
    }
    const argsSha256 = sha256Canonical(args);
    const approved = await this.requestApproval({
      toolName: `vcs.${action}`,
      args: { ...args, argsSha256 },
      summary,
      riskLevel: "medium",
      capability: "vcs.local",
      diffPreview: summary,
      argsSha256,
    });
    if (!approved) {
      throw new VcsError("APPROVAL_DENIED", "Operator denied the VCS action.");
    }
    void ctx;
  }

  private async approveBound(
    capability: "vcs.local" | "vcs.remotePush",
    toolName: string,
    args: Record<string, unknown>,
    preview: VcsDiffPreview,
    summary: string,
    ctx: { sessionId: string; agentId: string },
    recompute: () => Promise<VcsDiffPreview>
  ): Promise<void> {
    if (!this.requestApproval) {
      throw new VcsError("APPROVAL_REQUIRED", "Operator approval is required.");
    }
    const argsSha256 = sha256Canonical(args);
    const approved = await this.requestApproval({
      toolName,
      args: { ...args, argsSha256 },
      summary,
      riskLevel: capability === "vcs.remotePush" ? "high" : "medium",
      capability,
      diffPreview: formatDiffPreview(preview),
      argsSha256,
    });
    if (!approved) {
      throw new VcsError("APPROVAL_DENIED", "Operator denied the VCS action.");
    }
    const latest = await recompute();
    const latestArgs = this.bindArgs(preview.action, latest, {
      message: args.message,
      paths: args.paths,
    });
    if (sha256Canonical(latestArgs) !== argsSha256) {
      throw new VcsError(
        "PREVIEW_MISMATCH",
        "Approved preview no longer matches the worktree."
      );
    }
    void ctx;
  }

  private assertWorktreePath(record: WorktreeRecord, rel: string): void {
    const resolved = path.resolve(record.path, rel);
    const root = path.resolve(record.path);
    const relative = path.relative(root, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new VcsError("PATH_TRAVERSAL_BLOCKED", `Path '${rel}' escapes the run worktree.`);
    }
    if (!fs.existsSync(resolved) && !rel) {
      throw new VcsError("INVALID_PATH", "Commit path is required.");
    }
  }

  private safeRecord(
    runId: string,
    ctx: { sessionId: string; agentId: string },
    remote: string,
    ref?: string
  ): WorktreeRecord {
    try {
      return this.worktrees.get(runId);
    } catch (err: unknown) {
      this.blockPush(
        ctx,
        runId,
        err instanceof Error ? err.message : `Unknown worktree '${runId}'`
      );
    }
    void remote;
    void ref;
  }

  private blockPush(
    ctx: { sessionId: string; agentId: string },
    runId: string,
    reason: string
  ): never {
    auditVcs(this.audit, {
      ...ctx,
      toolName: "vcs.remotePush",
      outcome: "block",
      code: "VCS_PUSH_BLOCKED",
      reason: `${runId}: ${reason}`,
    });
    throw new VcsError("VCS_PUSH_BLOCKED", `Remote push blocked: ${reason}`);
  }
}
