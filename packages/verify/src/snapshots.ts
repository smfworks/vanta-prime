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

  listWorkspaceCheckpoints(): WorkspaceCheckpointRecord[] {
    const dir = checkpointsDir(this.workspaceRoot);
    return readCheckpointIndex(dir).slice().reverse();
  }

  getWorkspaceCheckpoint(id: string): WorkspaceCheckpointRecord | undefined {
    return this.listWorkspaceCheckpoints().find((checkpoint) => checkpoint.id === id);
  }

  takeWorkspaceCheckpoint(input: TakeWorkspaceCheckpointInput): WorkspaceCheckpointRecord {
    const files = collectWorkspaceFiles(this.workspaceRoot);
    const dir = snapshotsDir(this.workspaceRoot);
    const captured: WorkspaceCheckpointFile[] = [];
    for (const relPath of files) {
      const bytes = readWorkspaceFileBytes(this.workspaceRoot, relPath);
      if (!bytes) continue;
      const sha256 = writeBlob(dir, bytes);
      captured.push({ path: relPath, sha256 });
    }
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const evidencePayload = {
      snapshotId: id,
      kind: "workspace_checkpoint",
      files: captured,
    };
    const evidenceSha256 = sha256Canonical(evidencePayload);
    const record: WorkspaceCheckpointRecord = {
      id,
      sessionId: input.sessionId,
      label: input.label,
      createdAt,
      files: captured,
      filesCaptured: captured.length,
      evidenceSha256,
    };
    const checkpointRoot = checkpointsDir(this.workspaceRoot);
    writeCheckpointManifest(checkpointRoot, record);
    const index = readCheckpointIndex(checkpointRoot);
    index.push(record);
    writeCheckpointIndex(checkpointRoot, index);

    this.auditLog.append({
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: "snapshot.checkpoint",
      hookId: "snapshot",
      outcome: "allow",
      code: "SNAPSHOT_TAKEN",
      reason: `Workspace checkpoint ${id} recorded (${captured.length} files)`,
      evidenceSha256,
    });
    return record;
  }
}

export interface WorkspaceCheckpointFile {
  path: string;
  sha256: string;
}

export interface WorkspaceCheckpointRecord {
  id: string;
  sessionId: string;
  label: string;
  createdAt: string;
  files: WorkspaceCheckpointFile[];
  filesCaptured: number;
  evidenceSha256: string;
}

export interface TakeWorkspaceCheckpointInput {
  sessionId: string;
  agentId: string;
  label: string;
}

export type RestoreWorkspaceCheckpointResult =
  | {
      restored: true;
      snapshotId: string;
      filesRestored: number;
      evidenceSha256: string;
    }
  | {
      restored: false;
      code: "ROLLBACK_REFUSED_INTEGRITY" | "SNAPSHOT_NOT_FOUND";
      reason: string;
    };

const CHECKPOINT_INDEX_NAME = "index.json";
const CHECKPOINT_FILE_MAX = 2_000;
const CHECKPOINT_BYTES_MAX = 8 * 1024 * 1024;
const SKIP_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  "snapshots",
  "evidence",
  "verify",
  "persistent",
  "subagents",
  "sessions",
  "dist",
]);
const SKIP_FILE_NAMES = new Set([
  "settings.json",
  ".gateway-token",
]);
const GATEWAY_CONTROL_FILES = new Set([
  "vanta.db",
  "vanta.db-wal",
  "vanta.db-shm",
  "vanta.db.anchor.json",
  "vanta.db.checkpoint.json",
  "sources.db",
  "sources.db-wal",
  "sources.db-shm",
  "agents.db",
  "agents.db-wal",
  "agents.db-shm",
  "observability.db",
  "observability.db-wal",
  "observability.db-shm",
  "audit.db",
  "audit.db-wal",
  "audit.db-shm",
  "audit.db.anchor.json",
  "audit.db.checkpoint.json",
  "workflows/runs.sqlite",
  "workflows/runs.sqlite-wal",
  "workflows/runs.sqlite-shm",
  "verify/skills-provenance.json",
  "improve/lessons.db",
  "improve/lessons.db-wal",
  "improve/lessons.db-shm",
]);

function checkpointsDir(workspaceRoot: string): string {
  const parent = snapshotsDir(workspaceRoot);
  const dir = path.join(parent, "checkpoints");
  if (fs.existsSync(dir)) {
    const stats = fs.lstatSync(dir);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error("Checkpoint store path is not a confined directory.");
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(dir, 0o700);
  const real = fs.realpathSync(dir);
  if (!isWithinRoot(parent, real) || real !== dir) {
    throw new Error("Checkpoint store escaped the snapshot directory.");
  }
  return real;
}

function isCheckpointRecord(value: unknown): value is WorkspaceCheckpointRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.sessionId === "string" &&
    typeof row.label === "string" &&
    typeof row.createdAt === "string" &&
    typeof row.filesCaptured === "number" &&
    typeof row.evidenceSha256 === "string" &&
    Array.isArray(row.files)
  );
}

function readCheckpointIndex(dir: string): WorkspaceCheckpointRecord[] {
  const indexPath = path.join(dir, CHECKPOINT_INDEX_NAME);
  if (!fs.existsSync(indexPath)) return [];
  const raw = fs.readFileSync(indexPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const checkpoints = (parsed as { checkpoints?: unknown }).checkpoints;
  if (!Array.isArray(checkpoints)) return [];
  return checkpoints.filter(isCheckpointRecord);
}

function writeCheckpointIndex(dir: string, checkpoints: WorkspaceCheckpointRecord[]): void {
  const indexPath = path.join(dir, CHECKPOINT_INDEX_NAME);
  const tempPath = path.join(dir, `.index.${process.pid}.${Date.now()}.tmp`);
  const body = `${JSON.stringify({ checkpoints }, null, 2)}\n`;
  fs.writeFileSync(tempPath, body, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, indexPath);
  fs.chmodSync(indexPath, 0o600);
}

function writeCheckpointManifest(dir: string, record: WorkspaceCheckpointRecord): void {
  const filePath = path.join(dir, `${record.id}.json`);
  if (!isWithinRoot(dir, filePath)) {
    throw new Error("Checkpoint manifest escaped the store.");
  }
  const tempPath = path.join(dir, `.manifest.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tempPath, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, filePath);
  fs.chmodSync(filePath, 0o600);
}

function shouldSkipCheckpointPath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.some((part) => SKIP_DIR_NAMES.has(part))) return true;
  const base = parts[parts.length - 1] ?? "";
  if (SKIP_FILE_NAMES.has(base)) return true;
  if (GATEWAY_CONTROL_FILES.has(normalized)) return true;
  if (isProtectedControlPath(relPath)) return true;
  return false;
}

function collectWorkspaceFiles(workspaceRoot: string): string[] {
  const root = workspaceReal(workspaceRoot);
  const files: string[] = [];
  const walk = (absolute: string, rel: string): void => {
    if (files.length >= CHECKPOINT_FILE_MAX) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= CHECKPOINT_FILE_MAX) return;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (shouldSkipCheckpointPath(childRel)) continue;
      const childAbs = path.join(absolute, entry.name);
      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(childAbs);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) continue;
      if (stats.isDirectory()) {
        walk(childAbs, childRel);
        continue;
      }
      if (!stats.isFile()) continue;
      if (stats.size > CHECKPOINT_BYTES_MAX) continue;
      files.push(childRel.replaceAll("\\", "/"));
    }
  };
  walk(root, "");
  return files.sort();
}

function refuseCheckpoint(
  options: RestoreSnapshotOptions,
  checkpoint: WorkspaceCheckpointRecord | undefined,
  reason: string
): RestoreWorkspaceCheckpointResult {
  options.auditLog.append({
    sessionId: options.sessionId,
    agentId: options.agentId,
    toolName: "snapshot.checkpoint",
    hookId: "snapshot",
    outcome: "block",
    code: "ROLLBACK_REFUSED_INTEGRITY",
    reason,
    evidenceSha256: checkpoint?.evidenceSha256,
  });
  return {
    restored: false,
    code: "ROLLBACK_REFUSED_INTEGRITY",
    reason,
  };
}

/**
 * Restore a workspace checkpoint captured by SnapshotStore. Integrity
 * checks match per-file snapshot restore: audit chain, evidence binding,
 * and content-addressed blobs must all verify.
 */
export async function restoreWorkspaceCheckpoint(
  snapshotId: string,
  options: RestoreSnapshotOptions
): Promise<RestoreWorkspaceCheckpointResult> {
  const store = new SnapshotStore({
    workspaceRoot: options.workspaceRoot,
    auditLog: options.auditLog,
  });
  const checkpoint = store.getWorkspaceCheckpoint(snapshotId);
  if (!checkpoint) {
    return {
      restored: false,
      code: "SNAPSHOT_NOT_FOUND",
      reason: `Unknown workspace checkpoint '${snapshotId}'.`,
    };
  }

  const chain = options.auditLog.verifyChain();
  if (!chain.ok) {
    return refuseCheckpoint(
      options,
      checkpoint,
      `Audit chain verification failed${chain.brokenAt ? ` at row ${chain.brokenAt}` : ""}.`
    );
  }

  const events = options.auditLog.listAll();
  const taken = events.find(
    (event) =>
      event.code === "SNAPSHOT_TAKEN" &&
      event.evidenceSha256 === checkpoint.evidenceSha256
  );
  if (!taken) {
    return refuseCheckpoint(
      options,
      checkpoint,
      "Matching SNAPSHOT_TAKEN audit entry is missing or unbound."
    );
  }

  const expectedEvidence = sha256Canonical({
    snapshotId: checkpoint.id,
    kind: "workspace_checkpoint",
    files: checkpoint.files,
  });
  if (expectedEvidence !== checkpoint.evidenceSha256) {
    return refuseCheckpoint(
      options,
      checkpoint,
      "Checkpoint evidence digest does not match metadata."
    );
  }

  const expectedPaths = new Set(checkpoint.files.map((file) => file.path));
  try {
    const dir = snapshotsDir(options.workspaceRoot);
    for (const file of checkpoint.files) {
      if (isProtectedControlPath(file.path)) {
        return refuseCheckpoint(
          options,
          checkpoint,
          `Refusing to restore skipped path '${file.path}'.`
        );
      }
      // Live databases and audit anchors stay on the current process state.
      // Older checkpoints may still list those paths; never rewind them.
      if (shouldSkipCheckpointPath(file.path)) {
        continue;
      }
      const blob = blobPath(dir, file.sha256);
      if (!fs.existsSync(blob)) {
        return refuseCheckpoint(options, checkpoint, "Checkpoint blob is missing.");
      }
      const stats = fs.lstatSync(blob);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        return refuseCheckpoint(options, checkpoint, "Checkpoint blob is not a regular file.");
      }
      const bytes = fs.readFileSync(blob);
      if (sha256Bytes(bytes) !== file.sha256) {
        return refuseCheckpoint(
          options,
          checkpoint,
          "Checkpoint blob failed SHA-256 verification."
        );
      }
      const target = confinedTarget(options.workspaceRoot, file.path);
      atomicWriteFile(target, bytes);
    }

    for (const relPath of collectWorkspaceFiles(options.workspaceRoot)) {
      if (expectedPaths.has(relPath)) continue;
      const target = confinedTarget(options.workspaceRoot, relPath);
      if (!fs.existsSync(target)) continue;
      const stats = fs.lstatSync(target);
      if (stats.isSymbolicLink() || !stats.isFile()) continue;
      fs.unlinkSync(target);
    }
  } catch (err: unknown) {
    return refuseCheckpoint(
      options,
      checkpoint,
      err instanceof Error ? err.message : "Checkpoint restore failed closed."
    );
  }

  const evidenceSha256 = sha256Canonical({
    snapshotId: checkpoint.id,
    kind: "workspace_checkpoint",
    files: checkpoint.files,
    restored: true,
  });
  options.auditLog.append({
    sessionId: options.sessionId,
    agentId: options.agentId,
    toolName: "snapshot.checkpoint",
    hookId: "snapshot",
    outcome: "allow",
    code: "ROLLBACK_APPLIED",
    reason: `Restored workspace checkpoint ${checkpoint.id}`,
    evidenceSha256,
  });

  return {
    restored: true,
    snapshotId: checkpoint.id,
    filesRestored: checkpoint.files.length,
    evidenceSha256,
  };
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
