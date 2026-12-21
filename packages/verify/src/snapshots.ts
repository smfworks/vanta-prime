import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditLog } from "@vanta-prime/policy";
import { sha256Canonical } from "./canonical.js";
import { isProtectedControlPath } from "./protectedPaths.js";

export interface SnapshotRecord {
  id: string;
  path: string;
  beforeSha256: string | null;
  afterSha256: string | null;
  proposalId?: string;
  sessionId: string;
  toolName: string;
  createdAt: string;
  evidenceSha256: string;
}

export interface SnapshotStoreOptions {
  workspaceRoot: string;
  auditLog: AuditLog;
  onTaken?: (snapshot: SnapshotRecord) => void;
}

export interface TakeSnapshotInput {
  path: string;
  beforeContent: Buffer | string | null;
  afterContent: Buffer | string | null;
  sessionId: string;
  agentId: string;
  toolName: string;
  proposalId?: string;
}

export interface RestoreSnapshotOptions {
  workspaceRoot: string;
  auditLog: AuditLog;
  sessionId: string;
  agentId: string;
}

export type RestoreSnapshotResult =
  | {
      restored: true;
      snapshotId: string;
      path: string;
      evidenceSha256: string;
    }
  | {
      restored: false;
      code: "ROLLBACK_REFUSED_INTEGRITY" | "SNAPSHOT_NOT_FOUND";
      reason: string;
    };

const INDEX_NAME = "index.json";
const SHA256_NAME = /^[a-f0-9]{64}$/;

function sha256Bytes(value: Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function toBuffer(value: Buffer | string | null): Buffer | null {
  if (value === null) return null;
  return Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function workspaceReal(workspaceRoot: string): string {
  return fs.realpathSync(path.resolve(workspaceRoot));
}

function snapshotsDir(workspaceRoot: string): string {
  const root = workspaceReal(workspaceRoot);
  const dir = path.join(root, "snapshots");
  if (fs.existsSync(dir)) {
    const stats = fs.lstatSync(dir);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error("Snapshot store path is not a confined directory.");
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(dir, 0o700);
  const real = fs.realpathSync(dir);
  if (!isWithinRoot(root, real) || real !== dir) {
    throw new Error("Snapshot store escaped the workspace.");
  }
  return real;
}

function blobPath(dir: string, sha256: string): string {
  if (!SHA256_NAME.test(sha256)) {
    throw new Error("Invalid snapshot blob digest.");
  }
  const filePath = path.join(dir, sha256);
  if (!isWithinRoot(dir, filePath)) {
    throw new Error("Snapshot blob escaped the store.");
  }
  return filePath;
}

function writeBlob(dir: string, content: Buffer): string {
  const sha256 = sha256Bytes(content);
  const filePath = blobPath(dir, sha256);
  if (!fs.existsSync(filePath)) {
    try {
      fs.writeFileSync(filePath, content, { mode: 0o600, flag: "wx" });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  fs.chmodSync(filePath, 0o600);
  return sha256;
}

function readIndex(dir: string): SnapshotRecord[] {
  const indexPath = path.join(dir, INDEX_NAME);
  if (!fs.existsSync(indexPath)) return [];
  const raw = fs.readFileSync(indexPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const snapshots = (parsed as { snapshots?: unknown }).snapshots;
  if (!Array.isArray(snapshots)) return [];
  return snapshots.filter(isSnapshotRecord);
}

function isSnapshotRecord(value: unknown): value is SnapshotRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.path === "string" &&
    (row.beforeSha256 === null || typeof row.beforeSha256 === "string") &&
    (row.afterSha256 === null || typeof row.afterSha256 === "string") &&
    typeof row.sessionId === "string" &&
    typeof row.toolName === "string" &&
    typeof row.createdAt === "string" &&
    typeof row.evidenceSha256 === "string"
  );
}

function writeIndex(dir: string, snapshots: SnapshotRecord[]): void {
  const indexPath = path.join(dir, INDEX_NAME);
  const tempPath = path.join(dir, `.index.${process.pid}.${Date.now()}.tmp`);
  const body = `${JSON.stringify({ snapshots }, null, 2)}\n`;
  fs.writeFileSync(tempPath, body, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, indexPath);
  fs.chmodSync(indexPath, 0o600);
}

function normalizeRelPath(relPath: string): string {
  const normalized = path.posix.normalize(relPath.replaceAll("\\", "/"));
  if (
    !normalized ||
    normalized === "." ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    path.posix.isAbsolute(normalized)
  ) {
    throw new Error("Snapshot path must be workspace-relative.");
  }
  return normalized;
}

function confinedTarget(workspaceRoot: string, relPath: string): string {
  const root = workspaceReal(workspaceRoot);
  const target = path.resolve(root, relPath);
  if (!isWithinRoot(root, target)) {
    throw new Error("Snapshot target escaped the workspace.");
  }
  return target;
}

function atomicWriteFile(target: string, content: Buffer): void {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(
    dir,
    `.restore.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  fs.writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, target);
}

function refuse(
  options: RestoreSnapshotOptions,
  snapshot: SnapshotRecord | undefined,
  reason: string
): RestoreSnapshotResult {
  options.auditLog.append({
    sessionId: options.sessionId,
    agentId: options.agentId,
    toolName: snapshot?.toolName ?? "snapshot.restore",
    hookId: "snapshot",
    outcome: "block",
    code: "ROLLBACK_REFUSED_INTEGRITY",
    reason,
    evidenceSha256: snapshot?.evidenceSha256,
  });
  return {
    restored: false,
    code: "ROLLBACK_REFUSED_INTEGRITY",
    reason,
  };
}

/**
 * Content-addressed before/after snapshot store. Metadata survives restarts
 * via `<workspace>/snapshots/index.json`.
 */
export class SnapshotStore {
  private readonly workspaceRoot: string;
  private readonly auditLog: AuditLog;
  private readonly onTaken?: (snapshot: SnapshotRecord) => void;

  constructor(options: SnapshotStoreOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.auditLog = options.auditLog;
    this.onTaken = options.onTaken;
    snapshotsDir(this.workspaceRoot);
  }

  listSnapshots(): SnapshotRecord[] {
    const dir = snapshotsDir(this.workspaceRoot);
    return readIndex(dir).slice().reverse();
  }

  getSnapshot(id: string): SnapshotRecord | undefined {
    return this.listSnapshots().find((snapshot) => snapshot.id === id);
  }

  findByProposalId(proposalId: string): SnapshotRecord | undefined {
    return this.listSnapshots().find((snapshot) => snapshot.proposalId === proposalId);
  }

  takeSnapshot(input: TakeSnapshotInput): SnapshotRecord {
    const relPath = normalizeRelPath(input.path);
    if (isProtectedControlPath(relPath)) {
      throw new Error("Refusing to snapshot a protected control path.");
    }

    const dir = snapshotsDir(this.workspaceRoot);
    const before = toBuffer(input.beforeContent);
    const after = toBuffer(input.afterContent);
    const beforeSha256 = before ? writeBlob(dir, before) : null;
    const afterSha256 = after ? writeBlob(dir, after) : null;
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const evidencePayload = {
      snapshotId: id,
      path: relPath,
      beforeSha256,
      afterSha256,
      proposalId: input.proposalId ?? null,
    };
    const evidenceSha256 = sha256Canonical(evidencePayload);
    const record: SnapshotRecord = {
      id,
      path: relPath,
      beforeSha256,
      afterSha256,
      sessionId: input.sessionId,
      toolName: input.toolName,
      createdAt,
      evidenceSha256,
    };
    if (input.proposalId) record.proposalId = input.proposalId;

    const snapshots = readIndex(dir);
    snapshots.push(record);
    writeIndex(dir, snapshots);

    this.auditLog.append({
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: input.toolName,
      hookId: "snapshot",
      outcome: "allow",
      code: "SNAPSHOT_TAKEN",
      reason: `Snapshot ${id} recorded for ${relPath}`,
      evidenceSha256,
    });
    this.onTaken?.(record);
    return record;
  }
}

export function readWorkspaceFileBytes(
  workspaceRoot: string,
  relPath: string
): Buffer | null {
  const target = confinedTarget(workspaceRoot, normalizeRelPath(relPath));
  try {
    const stats = fs.lstatSync(target);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(`Refusing to snapshot non-file '${relPath}'.`);
    }
    return fs.readFileSync(target);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Verify-and-rollback: restore a snapshot only when the audit chain and
 * content-addressed before-blob are intact.
 */
export async function restoreSnapshot(
  snapshotId: string,
  options: RestoreSnapshotOptions
): Promise<RestoreSnapshotResult> {
  const store = new SnapshotStore({
    workspaceRoot: options.workspaceRoot,
    auditLog: options.auditLog,
  });
  const snapshot = store.getSnapshot(snapshotId);
  if (!snapshot) {
    return {
      restored: false,
      code: "SNAPSHOT_NOT_FOUND",
      reason: `Unknown snapshot '${snapshotId}'.`,
    };
  }

  const chain = options.auditLog.verifyChain();
  if (!chain.ok) {
    return refuse(
      options,
      snapshot,
      `Audit chain verification failed${chain.brokenAt ? ` at row ${chain.brokenAt}` : ""}.`
    );
  }

  const events = options.auditLog.listAll();
  const taken = events.find(
    (event) =>
      event.code === "SNAPSHOT_TAKEN" &&
      event.evidenceSha256 === snapshot.evidenceSha256
  );
  if (!taken) {
    return refuse(
      options,
      snapshot,
      "Matching SNAPSHOT_TAKEN audit entry is missing or unbound."
    );
  }

  const expectedEvidence = sha256Canonical({
    snapshotId: snapshot.id,
    path: snapshot.path,
    beforeSha256: snapshot.beforeSha256,
    afterSha256: snapshot.afterSha256,
    proposalId: snapshot.proposalId ?? null,
  });
  if (expectedEvidence !== snapshot.evidenceSha256) {
    return refuse(options, snapshot, "Snapshot evidence digest does not match metadata.");
  }

  let beforeBytes: Buffer | null = null;
  if (snapshot.beforeSha256) {
    try {
      const dir = snapshotsDir(options.workspaceRoot);
      const filePath = blobPath(dir, snapshot.beforeSha256);
      if (!fs.existsSync(filePath)) {
        return refuse(options, snapshot, "Snapshot before-content blob is missing.");
      }
      const stats = fs.lstatSync(filePath);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        return refuse(options, snapshot, "Snapshot before-content blob is not a regular file.");
      }
      beforeBytes = fs.readFileSync(filePath);
      if (sha256Bytes(beforeBytes) !== snapshot.beforeSha256) {
        return refuse(options, snapshot, "Snapshot before-content blob failed SHA-256 verification.");
      }
    } catch (err: unknown) {
      return refuse(
        options,
        snapshot,
        err instanceof Error ? err.message : "Snapshot blob could not be verified."
      );
    }
  }

  try {
    const target = confinedTarget(options.workspaceRoot, snapshot.path);
    if (isProtectedControlPath(snapshot.path)) {
      return refuse(options, snapshot, "Refusing to restore a protected control path.");
    }
    if (snapshot.beforeSha256 === null) {
      if (fs.existsSync(target)) {
        const stats = fs.lstatSync(target);
        if (stats.isSymbolicLink() || !stats.isFile()) {
          return refuse(options, snapshot, "Restore target is not a regular file.");
        }
        fs.unlinkSync(target);
      }
    } else if (beforeBytes) {
      atomicWriteFile(target, beforeBytes);
    } else {
      return refuse(options, snapshot, "Snapshot before-content is unavailable.");
    }
  } catch (err: unknown) {
    return refuse(
      options,
      snapshot,
      err instanceof Error ? err.message : "Snapshot restore failed closed."
    );
  }

  const evidenceSha256 = sha256Canonical({
    snapshotId: snapshot.id,
    path: snapshot.path,
    beforeSha256: snapshot.beforeSha256,
    afterSha256: snapshot.afterSha256,
    proposalId: snapshot.proposalId ?? null,
    restored: true,
  });
  options.auditLog.append({
    sessionId: options.sessionId,
    agentId: options.agentId,
    toolName: snapshot.toolName,
    hookId: "snapshot",
    outcome: "allow",
    code: "ROLLBACK_APPLIED",
    reason: `Restored snapshot ${snapshot.id} for ${snapshot.path}`,
    evidenceSha256,
  });

  return {
    restored: true,
    snapshotId: snapshot.id,
    path: snapshot.path,
    evidenceSha256,
  };
}
