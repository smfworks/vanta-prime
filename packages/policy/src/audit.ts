import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type AuditOutcome = "allow" | "block" | "require_approval" | "modify";

export interface AuditEventInput {
  sessionId: string;
  agentId: string;
  toolName: string;
  hookId: string;
  outcome: AuditOutcome;
  code?: string;
  reason?: string;
  evidenceSha256?: string;
}

export interface AuditEventRow extends AuditEventInput {
  id: number;
  timestamp: string;
  prevHash: string;
  entryHash: string;
}

export interface AuditEntry extends AuditEventRow {}

const GENESIS_HASH = "0".repeat(64);
const CHECKPOINT_INTERVAL = 10;

interface AuditSqlRow {
  id: number;
  timestamp: string;
  session_id: string;
  agent_id: string;
  tool_name: string;
  hook_id: string;
  outcome: AuditOutcome;
  code: string | null;
  reason: string | null;
  evidence_sha256: string | null;
  prev_hash: string;
  entry_hash: string;
}

interface AuditAnchor {
  headHash: string;
  rowCount: number;
  lastCheckpointId: number;
  legacyWatermarkId: number;
}

interface AuditCheckpoint {
  id: number;
  headHash: string;
  rowCount: number;
}

function mapAuditRow(r: AuditSqlRow): AuditEventRow {
  return {
    id: r.id,
    timestamp: r.timestamp,
    sessionId: r.session_id,
    agentId: r.agent_id,
    toolName: r.tool_name,
    hookId: r.hook_id,
    outcome: r.outcome,
    code: r.code ?? undefined,
    reason: r.reason ?? undefined,
    evidenceSha256: r.evidence_sha256 ?? undefined,
    prevHash: r.prev_hash,
    entryHash: r.entry_hash,
  };
}

function computeEntryHash(
  prevHash: string,
  fields: {
    id: number;
    timestamp: string;
    sessionId: string;
    agentId: string;
    toolName: string;
    hookId: string;
    outcome: string;
    code: string | null;
    reason: string | null;
    evidenceSha256?: string | null;
  }
): string {
  const parts: Array<string | number | null> = [
    prevHash,
    fields.id,
    fields.timestamp,
    fields.sessionId,
    fields.agentId,
    fields.toolName,
    fields.hookId,
    fields.outcome,
    fields.code,
    fields.reason,
  ];
  if (fields.evidenceSha256) {
    parts.push("evidenceSha256", fields.evidenceSha256);
  }
  const canonical = JSON.stringify(parts);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function computeLegacyEntryHash(
  prevHash: string,
  fields: {
    timestamp: string;
    sessionId: string;
    agentId: string;
    toolName: string;
    hookId: string;
    outcome: string;
    code: string | null;
    reason: string | null;
    evidenceSha256?: string | null;
  }
): string {
  const parts: Array<string | null> = [
    prevHash,
    fields.timestamp,
    fields.sessionId,
    fields.agentId,
    fields.toolName,
    fields.hookId,
    fields.outcome,
    fields.code,
    fields.reason,
  ];
  if (fields.evidenceSha256) {
    parts.push("evidenceSha256", fields.evidenceSha256);
  }
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function writeOwnerOnly(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, contents, { mode: 0o600 });
  try {
    fs.chmodSync(tempPath, 0o600);
  } catch {
    // best-effort on filesystems without POSIX permissions
  }
  fs.renameSync(tempPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // best-effort on filesystems without POSIX permissions
  }
}

/**
 * Append-only SQLite audit log with hash chaining. Every policy decision is
 * recorded with prev_hash -> entry_hash so tampering breaks verifyChain().
 * An external anchor file records head hash, row count, and last checkpoint
 * so tail truncation or SQLite rewrite fails closed.
 */
export class AuditLog {
  private readonly db: Database.Database;
  private readonly dbPath: string;
  private readonly anchorPath: string;
  private readonly checkpointPath: string;

  private memoryAnchor: AuditAnchor | undefined;
  private memoryCheckpoint: AuditCheckpoint | undefined;
  private readonly persistFiles: boolean;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.persistFiles = dbPath !== ":memory:";
    this.anchorPath = `${dbPath}.anchor.json`;
    this.checkpointPath = `${dbPath}.checkpoint.json`;
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initSchema();
    this.bootstrapAnchorIfNeeded();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        hook_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        code TEXT,
        reason TEXT,
        evidence_sha256 TEXT,
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_events_time ON audit_events(id);
    `);
    this.ensureEvidenceColumn();
  }

  private ensureEvidenceColumn(): void {
    const columns = this.db
      .prepare("PRAGMA table_info(audit_events)")
      .all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "evidence_sha256")) {
      this.db.exec("ALTER TABLE audit_events ADD COLUMN evidence_sha256 TEXT");
    }
  }

  private lastHash(): string {
    const row = this.db
      .prepare("SELECT entry_hash FROM audit_events ORDER BY id DESC LIMIT 1")
      .get() as { entry_hash: string } | undefined;
    return row?.entry_hash ?? GENESIS_HASH;
  }

  private nextId(): number {
    const row = this.db
      .prepare("SELECT id FROM audit_events ORDER BY id DESC LIMIT 1")
      .get() as { id: number } | undefined;
    return (row?.id ?? 0) + 1;
  }

  private readJson<T>(filePath: string): T | undefined {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  private readAnchor(): AuditAnchor | undefined {
    return this.persistFiles ? this.readJson<AuditAnchor>(this.anchorPath) : this.memoryAnchor;
  }

  private readCheckpoint(): AuditCheckpoint | undefined {
    return this.persistFiles
      ? this.readJson<AuditCheckpoint>(this.checkpointPath)
      : this.memoryCheckpoint;
  }

  private persistAnchor(anchor: AuditAnchor): void {
    if (!this.persistFiles) {
      this.memoryAnchor = anchor;
      return;
    }
    writeOwnerOnly(this.anchorPath, `${JSON.stringify(anchor)}\n`);
  }

  private persistCheckpoint(checkpoint: AuditCheckpoint): void {
    if (!this.persistFiles) {
      this.memoryCheckpoint = checkpoint;
      return;
    }
    writeOwnerOnly(this.checkpointPath, `${JSON.stringify(checkpoint)}\n`);
  }

  private rowFields(row: AuditSqlRow): {
    timestamp: string;
    sessionId: string;
    agentId: string;
    toolName: string;
    hookId: string;
    outcome: string;
    code: string | null;
    reason: string | null;
    evidenceSha256?: string | null;
  } {
    return {
      timestamp: row.timestamp,
      sessionId: row.session_id,
      agentId: row.agent_id,
      toolName: row.tool_name,
      hookId: row.hook_id,
      outcome: row.outcome,
      code: row.code,
      reason: row.reason,
      evidenceSha256: row.evidence_sha256,
    };
  }

  private hashMatches(
    row: AuditSqlRow,
    allowLegacy: boolean
  ): boolean {
    const fields = this.rowFields(row);
    const expected = computeEntryHash(row.prev_hash, { id: row.id, ...fields });
    if (expected === row.entry_hash) return true;
    if (!allowLegacy) return false;
    return computeLegacyEntryHash(row.prev_hash, fields) === row.entry_hash;
  }

  private walkChain(
    rows: AuditSqlRow[],
    legacyWatermarkId: number
  ): { ok: boolean; brokenAt?: number } {
    let prev = GENESIS_HASH;
    for (const row of rows) {
      if (row.prev_hash !== prev) {
        return { ok: false, brokenAt: row.id };
      }
      if (!this.hashMatches(row, row.id <= legacyWatermarkId)) {
        return { ok: false, brokenAt: row.id };
      }
      prev = row.entry_hash;
    }
    return { ok: true };
  }

  private inferLegacyWatermark(rows: AuditSqlRow[]): number {
    let watermark = 0;
    for (const row of rows) {
      const fields = this.rowFields(row);
      const expected = computeEntryHash(row.prev_hash, { id: row.id, ...fields });
      if (expected === row.entry_hash) continue;
      if (computeLegacyEntryHash(row.prev_hash, fields) === row.entry_hash) {
        watermark = Math.max(watermark, row.id);
      }
    }
    return watermark;
  }

  private bootstrapAnchorIfNeeded(): void {
    if (!this.persistFiles) return;
    const existing = this.readAnchor();
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id ASC")
      .all() as AuditSqlRow[];
    if (existing) {
      if (typeof existing.legacyWatermarkId !== "number") {
        const inferred = this.inferLegacyWatermark(rows);
        this.persistAnchor({
          headHash: existing.headHash,
          rowCount: existing.rowCount,
          lastCheckpointId: existing.lastCheckpointId,
          legacyWatermarkId: inferred,
        });
      }
      return;
    }
    if (rows.length === 0) return;
    const watermark = rows[rows.length - 1]!.id;
    const walked = this.walkChain(rows, watermark);
    if (!walked.ok) return;
    const last = rows[rows.length - 1]!;
    this.persistAnchor({
      headHash: last.entry_hash,
      rowCount: rows.length,
      lastCheckpointId: 0,
      legacyWatermarkId: watermark,
    });
  }

  append(event: AuditEventInput): AuditEventRow {
    const appendTxn = this.db.transaction(() => {
      const timestamp = new Date().toISOString();
      const prevHash = this.lastHash();
      const id = this.nextId();
      const code = event.code ?? null;
      const reason = event.reason ?? null;
      const evidenceSha256 = event.evidenceSha256 ?? null;
      const entryHash = computeEntryHash(prevHash, {
        id,
        timestamp,
        sessionId: event.sessionId,
        agentId: event.agentId,
        toolName: event.toolName,
        hookId: event.hookId,
        outcome: event.outcome,
        code,
        reason,
        evidenceSha256,
      });

      this.db
        .prepare(
          `INSERT INTO audit_events
            (id, timestamp, session_id, agent_id, tool_name, hook_id, outcome, code, reason, evidence_sha256, prev_hash, entry_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          timestamp,
          event.sessionId,
          event.agentId,
          event.toolName,
          event.hookId,
          event.outcome,
          code,
          reason,
          evidenceSha256,
          prevHash,
          entryHash
        );

      const countRow = this.db
        .prepare("SELECT COUNT(*) AS count FROM audit_events")
        .get() as { count: number };
      const previousAnchor = this.readAnchor();
      const lastCheckpointId =
        id % CHECKPOINT_INTERVAL === 0 ? id : (previousAnchor?.lastCheckpointId ?? 0);

      return {
        id,
        timestamp,
        ...event,
        evidenceSha256: evidenceSha256 ?? undefined,
        prevHash,
        entryHash,
        rowCount: countRow.count,
        lastCheckpointId,
        writeCheckpoint: id % CHECKPOINT_INTERVAL === 0,
        legacyWatermarkId: previousAnchor?.legacyWatermarkId ?? 0,
      };
    });

    const committed = appendTxn();
    if (committed.writeCheckpoint) {
      this.persistCheckpoint({
        id: committed.id,
        headHash: committed.entryHash,
        rowCount: committed.rowCount,
      });
    }
    this.persistAnchor({
      headHash: committed.entryHash,
      rowCount: committed.rowCount,
      lastCheckpointId: committed.lastCheckpointId,
      legacyWatermarkId: committed.legacyWatermarkId,
    });
    return {
      id: committed.id,
      timestamp: committed.timestamp,
      sessionId: committed.sessionId,
      agentId: committed.agentId,
      toolName: committed.toolName,
      hookId: committed.hookId,
      outcome: committed.outcome,
      code: committed.code,
      reason: committed.reason,
      evidenceSha256: committed.evidenceSha256,
      prevHash: committed.prevHash,
      entryHash: committed.entryHash,
    };
  }

  tail(limit = 50): AuditEventRow[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id DESC LIMIT ?")
      .all(safeLimit) as AuditSqlRow[];
    return rows.map(mapAuditRow);
  }

  /** Full chain in insertion order. Used by snapshot restore integrity checks. */
  listAll(): AuditEventRow[] {
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id ASC")
      .all() as AuditSqlRow[];
    return rows.map(mapAuditRow);
  }

  /**
   * Recomputes the hash chain from the last valid checkpoint and checks the
   * external anchor so truncated or rewritten databases fail closed.
   */
  verifyChain(): { ok: boolean; count: number; brokenAt?: number } {
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id ASC")
      .all() as AuditSqlRow[];

    const anchor = this.readAnchor();
    if (rows.length === 0) {
      if (anchor && (anchor.rowCount !== 0 || anchor.headHash !== GENESIS_HASH)) {
        return { ok: false, count: 0, brokenAt: 0 };
      }
      return { ok: true, count: 0 };
    }

    if (!anchor) {
      return { ok: false, count: rows.length, brokenAt: rows[0]?.id };
    }
    if (anchor.rowCount !== rows.length) {
      return { ok: false, count: rows.length, brokenAt: rows[rows.length - 1]?.id };
    }
    const last = rows[rows.length - 1]!;
    if (anchor.headHash !== last.entry_hash) {
      return { ok: false, count: rows.length, brokenAt: last.id };
    }

    const checkpoint = this.readCheckpoint();
    if (
      checkpoint &&
      checkpoint.id === anchor.lastCheckpointId &&
      checkpoint.rowCount > 0
    ) {
      const checkpointRow = rows.find((row) => row.id === checkpoint.id);
      if (!checkpointRow || checkpointRow.entry_hash !== checkpoint.headHash) {
        return { ok: false, count: rows.length, brokenAt: checkpoint.id };
      }
    }

    const walked = this.walkChain(rows, anchor.legacyWatermarkId ?? 0);
    if (!walked.ok) {
      return { ok: false, count: rows.length, brokenAt: walked.brokenAt };
    }
    return { ok: true, count: rows.length };
  }

  close(): void {
    this.db.close();
  }
}
