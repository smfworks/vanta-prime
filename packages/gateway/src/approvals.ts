import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { confineToWorkspace,
  resolveRealPath, redactSettingsValue } from "@vanta-prime/policy";
import {
  ApprovalStore,
  type PersistedApproval,
  type PersistedApprovalStatus,
} from "./approvalStore.js";
import type {
  GuardClient,
  GuardDecision,
  GuardVia,
} from "./guardClient.js";

export type ApprovalRisk = "medium" | "high";
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "denied"
  | "expired"
  | "cancelled";
export type ApprovalBackend = "local" | "docker" | "ssh";

const TOOL_CAPABILITIES: Record<string, string> = {
  fs_read: "filesystem.readWorkspace",
  fs_write: "filesystem.writeWorkspace",
  fs_delete: "filesystem.deleteWorkspace",
  shell_exec: "shell.localExec",
  web_fetch: "network.outboundHttp",
  browser_navigate: "browser.automation",
  browser_click: "browser.automation",
  browser_type: "browser.automation",
  browser_page_text: "browser.automation",
  browser_screenshot: "browser.automation",
  subagent_spawn: "subagents.spawn",
  memory_write: "memory.autoPersist",
  skill_write: "skills.selfModify",
  skill_create: "skills.selfModify",
  skill_refine: "skills.selfModify",
  skill_list: "filesystem.readWorkspace",
  skill_load: "filesystem.readWorkspace",
  skill_resource_read: "filesystem.readWorkspace",
  cron_create: "scheduler.cronWrite",
  cron_delete: "scheduler.cronWrite",
  cron_setEnabled: "scheduler.cronWrite",
  "cron.create": "scheduler.cronWrite",
  "cron.delete": "scheduler.cronWrite",
  "cron.setEnabled": "scheduler.cronWrite",
  "vcs.worktree.create": "vcs.local",
  "vcs.worktree.list": "vcs.local",
  "vcs.worktree.diff": "vcs.local",
  "vcs.worktree.commit": "vcs.local",
  "vcs.worktree.remove": "vcs.local",
  "vcs.worktree.apply": "vcs.local",
  "vcs.remotePush": "vcs.remotePush",
  media_generate: "media.generate",
  "media.generate": "media.generate",
  "sources.ingest": "filesystem.writeWorkspace",
  "sources.remove": "filesystem.writeWorkspace",
  backend_docker: "backends.docker",
  backend_ssh: "backends.ssh",
};

export function capabilityForApprovalTool(toolName: string): string | undefined {
  return TOOL_CAPABILITIES[toolName];
}

export function persistedStatusFor(
  status: Exclude<ApprovalStatus, "pending">
): Exclude<PersistedApprovalStatus, "pending"> {
  switch (status) {
    case "approved":
    case "denied":
    case "expired":
      return status;
    case "cancelled":
      return "aborted";
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function approvalBackendForRequest(
  toolName: string,
  args: Record<string, unknown> | undefined
): ApprovalBackend {
  if (toolName === "backend_docker") return "docker";
  if (toolName === "backend_ssh") return "ssh";
  if (toolName === "subagent_spawn") {
    const backendKind = args?.backendKind;
    if (backendKind === "docker" || backendKind === "ssh") return backendKind;
  }
  return "local";
}

export interface ApprovalRequestInput {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: ApprovalRisk;
  agentId?: string;
  sessionId?: string;
  backend?: ApprovalBackend;
  source?: string;
  capability?: string;
  /** Optional precomputed diff-first preview for VCS and other mutating proposals. */
  diffPreview?: string;
  argsSha256?: string;
  /** When aborted, the pending approval is cancelled and the waiter unblocks. */
  signal?: AbortSignal;
}

export interface ApprovalRecord
  extends Omit<ApprovalRequestInput, "signal"> {
  id: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  diffPreview?: string;
  argsSha256?: string;
}

interface PendingApproval {
  record: ApprovalRecord;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export interface GuardInterceptor {
  configured: boolean;
  configError?: string;
  client: GuardClient | null;
  onDecision?: (info: {
    record: ApprovalRecord;
    requestId: string;
    decision: GuardDecision;
    via: GuardVia;
    reason: string;
    auditId: number;
    auditHash: string;
  }) => void;
  onAbortTask?: (info: {
    taskId: string;
    sessionId?: string;
    agentId?: string;
    reason: string;
  }) => void;
}

export interface ApprovalBrokerOptions {
  workspaceRoot: string;
  timeoutMs?: number;
  blockedPathPatterns?: () => readonly string[];
  redactionSecrets?: () => readonly string[];
  store?: ApprovalStore;
  guardInterceptor?: GuardInterceptor;
  onRequest?: (record: ApprovalRecord) => void;
  onResolved?: (record: ApprovalRecord) => void;
  onRestartExpired?: (record: PersistedApproval) => void;
}

function makeUnifiedDiff(
  relPath: string,
  before: string,
  after: string,
  scrubText: (text: string) => string
): string | undefined {
  if (before === after) return undefined;
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const context = 3;
  const fromA = Math.max(0, start - context);
  const toA = Math.min(a.length, endA + context + 1);
  const fromB = Math.max(0, start - context);
  const toB = Math.min(b.length, endB + context + 1);

  const lines: string[] = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${fromA + 1},${Math.max(1, toA - fromA)} +${fromB + 1},${Math.max(1, toB - fromB)} @@`,
  ];
  for (let i = fromA; i < start; i++) lines.push(` ${a[i]}`);
  for (let i = start; i <= endA; i++) lines.push(`-${a[i]}`);
  for (let i = start; i <= endB; i++) lines.push(`+${b[i]}`);
  const tailLen = Math.min(context, a.length - 1 - endA, b.length - 1 - endB);
  for (let i = 1; i <= tailLen; i++) {
    lines.push(` ${a[endA + i]}`);
  }

  let diff = scrubText(lines.join("\n"));
  if (diff.length > 8000) {
    diff = `${diff.slice(0, 8000)}\n… diff truncated`;
  }
  return diff;
}

const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_PREVIEW_CHARS = 256 * 1024;

async function previewDiff(
  workspaceRoot: string,
  input: ApprovalRequestInput,
  blockedPatterns: readonly string[],
  scrubText: (text: string) => string
): Promise<string | undefined> {
  const target = input.args.path;
  if (typeof target !== "string") return undefined;

  if (input.toolName === "fs_delete") {
    const deleteConfined = confineToWorkspace(workspaceRoot, target, blockedPatterns);
    if (!deleteConfined.ok) {
      return `Diff preview unavailable: ${deleteConfined.reason}`;
    }
    const deleteRel = path
      .relative(resolveRealPath(workspaceRoot), deleteConfined.resolved)
      .replaceAll(path.sep, "/");
    try {
      const candidate = path.resolve(workspaceRoot, target);
      if ((await fsp.lstat(candidate)).isSymbolicLink()) {
        return `Delete preview unavailable: '${deleteRel}' is a symlink. Only a single regular file is supported.`;
      }
      const stats = await fsp.stat(deleteConfined.resolved);
      if (!stats.isFile()) return "Delete preview unavailable: not a regular file.";
      if (stats.size > MAX_PREVIEW_BYTES) {
        return "File will be removed (preview truncated: file larger than 256 KB).";
      }
      const before = await fsp.readFile(deleteConfined.resolved, "utf8");
      const diff = makeUnifiedDiff(deleteRel, before, "", scrubText);
      return diff ?? "File is empty and will be removed.";
    } catch {
      return "File will be removed.";
    }
  }

  const next = input.args.content;
  if (typeof next !== "string") return undefined;
  if (!["fs_write", "skill_create", "skill_refine"].includes(input.toolName)) {
    return undefined;
  }

  const confined = confineToWorkspace(workspaceRoot, target, blockedPatterns);
  if (!confined.ok) {
    return `Diff preview unavailable: ${confined.reason}`;
  }
  const rel = path
    .relative(resolveRealPath(workspaceRoot), confined.resolved)
    .replaceAll(path.sep, "/");
  let before = "";
  try {
    const stats = await fsp.stat(confined.resolved);
    if (!stats.isFile()) return "Diff preview unavailable: not a regular file.";
    if (stats.size > MAX_PREVIEW_BYTES) {
      return "Diff preview unavailable: existing file is larger than 256 KB.";
    }
    before = await fsp.readFile(confined.resolved, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      return "Diff preview unavailable: existing file could not be read.";
    }
    // New file: every line is an addition.
  }
  const scrubbedNext = scrubText(next);
  const nextPreview =
    scrubbedNext.length > MAX_PREVIEW_CHARS
      ? `${scrubbedNext.slice(0, MAX_PREVIEW_CHARS)}\n… new content truncated`
      : scrubbedNext;
  const diff = makeUnifiedDiff(rel, before, nextPreview, scrubText);
  if (!diff) return "No textual changes.";
  return diff;
}

/**
 * Connects policy "ask" decisions to the authenticated operator. Every
 * approval request is broadcast on the gateway event stream, recorded in the
 * audit log, and settles on `approval.respond` or fail-closed timeout.
 */
export class ApprovalBroker {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly timeoutMs: number;
  private closed = false;

  constructor(private readonly options: ApprovalBrokerOptions) {
    this.timeoutMs = options.timeoutMs ?? 300_000;
    if (options.store) {
      const expired = options.store.expirePendingFromRestart();
      for (const record of expired) {
        options.onRestartExpired?.(record);
      }
    }
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  list(): ApprovalRecord[] {
    return [...this.pending.values()].map((p) => ({ ...p.record }));
  }

  async request(input: ApprovalRequestInput): Promise<boolean> {
    if (this.closed) return false;
    if (input.signal?.aborted) return false;

    const now = Date.now();
    const secrets = this.options.redactionSecrets?.() ?? [];
    const scrubText = (text: string) => redactSettingsValue(text, secrets) as string;
    const blockedPatterns = this.options.blockedPathPatterns?.() ?? [];
    const preview =
      typeof input.diffPreview === "string" && input.diffPreview.length > 0
        ? scrubText(input.diffPreview)
        : await previewDiff(
            this.options.workspaceRoot,
            input,
            blockedPatterns,
            scrubText
          );
    const { signal: _signal, ...persisted } = input;
    const record: ApprovalRecord = {
      ...persisted,
      // Operators and the approval store get a masked copy. The caller keeps the
      // original arguments and runs those once the request is approved.
      args: redactSettingsValue(input.args, secrets) as Record<string, unknown>,
      summary: scrubText(input.summary),
      id: `apr_${crypto.randomBytes(8).toString("hex")}`,
      status: "pending",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.timeoutMs).toISOString(),
    };
    if (preview !== undefined) {
      record.diffPreview = preview;
    }
    if (typeof input.argsSha256 === "string" && input.argsSha256.length > 0) {
      record.argsSha256 = input.argsSha256;
    }
    if (!record.capability) {
      record.capability = capabilityForApprovalTool(record.toolName);
    }
    if (this.closed) return false;
    if (input.signal?.aborted) return false;

    try {
      this.options.store?.insertPending({
        id: record.id,
        sessionId: record.sessionId ?? "gateway",
        toolName: record.toolName,
        capability: record.capability ?? null,
        risk: record.riskLevel,
        backend: record.backend ?? null,
        origin: record.agentId ?? "operator",
        argsJson: JSON.stringify(record.args ?? {}),
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      });
    } catch {
      return false;
    }

    if (this.options.guardInterceptor?.configured) {
      return this.requestViaGuard(record, input.signal);
    }

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.finish(record.id, false, "expired");
      }, this.timeoutMs);
      timer.unref?.();
      const onAbort = (): void => {
        this.finish(record.id, false, "cancelled");
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(record.id, {
        record,
        resolve,
        timer,
        signal: input.signal,
        onAbort,
      });
      this.options.onRequest?.({ ...record });
    });
  }

  resolve(id: string, approved: boolean): ApprovalRecord | undefined {
    return this.finish(id, approved, approved ? "approved" : "denied");
  }

  close(): void {
    this.closed = true;
    for (const id of [...this.pending.keys()]) {
      this.finish(id, false, "denied");
    }
  }

  private finish(
    id: string,
    approved: boolean,
    status: Exclude<ApprovalStatus, "pending">
  ): ApprovalRecord | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) {
      pending.signal.removeEventListener("abort", pending.onAbort);
    }
    this.pending.delete(id);
    pending.record.status = status;
    try {
      this.options.store?.updateDecision(
        id,
        persistedStatusFor(status),
        status === "approved" || status === "denied" ? "operator" : "gateway",
        status === "cancelled" ? "aborted" : status
      );
    } catch {
      // Persistence failures must not keep the waiter blocked.
    }
    this.options.onResolved?.({ ...pending.record });
    pending.resolve(approved);
    return { ...pending.record };
  }

  private async requestViaGuard(
    record: ApprovalRecord,
    signal?: AbortSignal
  ): Promise<boolean> {
    const guard = this.options.guardInterceptor;
    if (!guard) return false;
    this.options.onRequest?.({ ...record });

    const taskId = record.sessionId ?? record.agentId ?? "gateway";
    const addon =
      record.source ??
      (record.toolName.startsWith("desk_") ? "vanta-desk" : "vanta-prime");

    if (!guard.client) {
      const reason =
        guard.configError ??
        "Vanta Guard is misconfigured; failing closed.";
      record.status = "denied";
      try {
        this.options.store?.updateDecision(
          record.id,
          "denied",
          "vanta-guard",
          reason
        );
      } catch {
        // best effort
      }
      guard.onDecision?.({
        record: { ...record },
        requestId: crypto.randomUUID(),
        decision: "DENY",
        via: "fail_closed",
        reason,
        auditId: 0,
        auditHash: "",
      });
      this.options.onResolved?.({ ...record });
      return false;
    }

    if (this.closed || signal?.aborted) {
      record.status = "cancelled";
      try {
        this.options.store?.updateDecision(
          record.id,
          "aborted",
          "gateway",
          "aborted"
        );
      } catch {
        // best effort
      }
      this.options.onResolved?.({ ...record });
      return false;
    }

    const requestId = crypto.randomUUID();
    const res = await guard.client.approve({
      request_id: requestId,
      task_id: taskId,
      addon,
      tool: record.toolName,
      risk: record.riskLevel,
      summary: record.summary,
      arguments: record.args ?? {},
      timeout_secs: Math.max(1, Math.min(600, Math.round(this.timeoutMs / 1000))),
    });

    const allowed =
      res.decision === "ALLOW_ONCE" || res.decision === "ALLOW_SESSION";
    const status: Exclude<ApprovalStatus, "pending"> = allowed
      ? "approved"
      : res.decision === "ABORT_TASK"
        ? "cancelled"
        : res.via === "timeout"
          ? "expired"
          : "denied";

    record.status = status;
    try {
      this.options.store?.updateDecision(
        record.id,
        persistedStatusFor(status),
        "vanta-guard",
        res.reason
      );
    } catch {
      // Persistence failures must not block resolution.
    }

    guard.onDecision?.({
      record: { ...record },
      requestId: res.request_id,
      decision: res.decision,
      via: res.via,
      reason: res.reason,
      auditId: res.audit_id,
      auditHash: res.audit_hash,
    });

    if (res.decision === "ABORT_TASK") {
      guard.onAbortTask?.({
        taskId,
        sessionId: record.sessionId,
        agentId: record.agentId,
        reason: res.reason,
      });
    }

    if (allowed) {
      void guard.client.recordOutcome({
        request_id: res.request_id,
        task_id: taskId,
        addon,
        tool: record.toolName,
        status: "ok",
        detail: { decision: res.decision, via: res.via },
      });
    }

    this.options.onResolved?.({ ...record });
    return allowed;
  }
}
