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

export const AUDIT_OUTCOMES: readonly AuditOutcome[] = [
  "allow",
  "block",
  "require_approval",
  "modify",
];

/** Every filter is optional. Filters that are set must all match (SQL AND). */
export interface AuditQueryOptions {
  /** One outcome, or a list of which any may match. An empty list means no filter. */
  outcome?: AuditOutcome | readonly AuditOutcome[];
  /** Case-insensitive (ASCII) substring, so a full tool name also finds that tool. */
  toolName?: string;
  /** Exact match. */
  sessionId?: string;
  /** Exact match. */
  agentId?: string;
  /**
   * Case-insensitive (ASCII) substring of the tool name, reason, code,
   * session id, agent id or hook id. Matched literally: % and _ are not wildcards.
   */
  search?: string;
  /** Inclusive lower bound, as any timestamp `Date` can parse. */
  since?: string;
  /** Inclusive upper bound, as any timestamp `Date` can parse. */
  until?: string;
  /** Returns only events with a lower id. Pass the previous page's `nextCursor`. */
  cursor?: number;
  /** Clamped to 1..500. Defaults to 50. */
  limit?: number;
}

export interface AuditQueryResult {
  /** Newest first. */
  events: AuditEventRow[];
  /** Every event that matches the filters, ignoring `cursor` and `limit`. */
  total: number;
  /** The oldest returned id when older matches remain, otherwise null. */
  nextCursor: number | null;
  hasMore: boolean;
}

export type AuditAppendListener = (event: AuditEventRow) => void;

/** Thrown for filters that cannot be applied, so a bad filter never widens the results. */
export class AuditQueryError extends Error {
  override readonly name = "AuditQueryError";
}

const DEFAULT_QUERY_LIMIT = 50;
const MAX_QUERY_LIMIT = 500;
const SEARCH_COLUMNS = [
  "tool_name",
  "reason",
  "code",
  "session_id",
  "agent_id",
  "hook_id",
] as const;

function clampLimit(limit: number): number {
  return Math.max(1, Math.min(MAX_QUERY_LIMIT, Math.floor(limit)));
}

/** Stored timestamps are UTC ISO strings, so bounds must have the same form to compare. */
function isoBound(value: string, name: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AuditQueryError(`${name} must be a valid timestamp.`);
  }
  return date.toISOString();
}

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
  private readonly appendListeners = new Set<AuditAppendListener>();

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.persistFiles = dbPath !== ":memory:";
    this.anchorPath = `${dbPath}.anchor.json`;
    this.checkpointPath = `${dbPath}.checkpoint.json`;
    const fresh = !this.persistFiles || (!fs.existsSync(dbPath) &&
      !fs.existsSync(this.anchorPath) && !fs.existsSync(this.checkpointPath));
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initSchema();
    if (fresh) {
      this.persistAnchor({ headHash: GENESIS_HASH, rowCount: 0, lastCheckpointId: 0, legacyWatermarkId: 0 });
    }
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

  /** Establish trust explicitly after operator authorization at the gateway. */
  migrateAnchor(expectedCount: unknown): AuditAnchor {
    if (!this.persistFiles || !Number.isSafeInteger(expectedCount)) {
      throw new Error("Migration requires a persistent database and an expected row count.");
    }
    return this.db.transaction(() => {
      if (fs.lstatSync(this.anchorPath, { throwIfNoEntry: false })) {
        throw new Error("Refusing to replace an existing audit anchor.");
      }
      const rows = this.db.prepare("SELECT * FROM audit_events ORDER BY id").all() as AuditSqlRow[];
      const sequence = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'audit_events'")
        .pluck().all();
      if (rows.length !== expectedCount || rows.some((row, index) => row.id !== index + 1) ||
          sequence.length > 1 || (sequence.length ? sequence[0] : 0) !== rows.length) {
        throw new Error("Inconsistent audit count or sequence.");
      }

      // Only the initial contiguous prefix may use hashes that omit the row ID.
      const legacyWatermarkId = this.inferLegacyWatermark(rows);
      if (!this.walkChain(rows, legacyWatermarkId).ok ||
          rows.some(row => row.id <= legacyWatermarkId && this.hashMatches(row, false))) {
        throw new Error("Invalid audit chain.");
      }
      let lastCheckpointId = 0;
      if (fs.lstatSync(this.checkpointPath, { throwIfNoEntry: false })) {
        const checkpoint = this.readCheckpoint();
        const id = rows.length - rows.length % CHECKPOINT_INTERVAL;
        if (!id || checkpoint?.id !== id || checkpoint.rowCount !== id ||
            checkpoint.headHash !== rows[id - 1]!.entry_hash) {
          throw new Error("Invalid audit checkpoint.");
        }
        lastCheckpointId = id;
      }
      const anchor = {
        headHash: rows.at(-1)?.entry_hash ?? GENESIS_HASH,
        rowCount: rows.length, lastCheckpointId, legacyWatermarkId,
      };
      fs.writeFileSync(this.anchorPath, JSON.stringify(anchor) + "\n", { flag: "wx", mode: 0o600 });
      return anchor;
    }).immediate();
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
    const anchor = this.persistFiles ? this.readJson<AuditAnchor>(this.anchorPath) : this.memoryAnchor;
    if (!anchor || typeof anchor.headHash !== "string" || !/^[a-f0-9]{64}$/.test(anchor.headHash) ||
        !Number.isSafeInteger(anchor.rowCount) || anchor.rowCount < 0 ||
        !Number.isSafeInteger(anchor.lastCheckpointId) || anchor.lastCheckpointId < 0 ||
        anchor.lastCheckpointId > anchor.rowCount) return undefined;
    // Older anchored logs predate the watermark. Never rewrite them on open.
    if (!("legacyWatermarkId" in (anchor as object))) {
      const rows = this.db.prepare("SELECT * FROM audit_events ORDER BY id").all() as AuditSqlRow[];
      return { ...anchor, legacyWatermarkId: this.inferLegacyWatermark(rows) };
    }
    return Number.isSafeInteger(anchor.legacyWatermarkId) && anchor.legacyWatermarkId >= 0 &&
      anchor.legacyWatermarkId <= anchor.rowCount ? anchor : undefined;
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

  /**
   * Calls `listener` after each event is committed and anchored. Listeners
   * observe only: a throwing listener never affects the append. Returns an
   * unsubscribe function.
   */
  onAppend(listener: AuditAppendListener): () => void {
    this.appendListeners.add(listener);
    return () => {
      this.appendListeners.delete(listener);
    };
  }

  append(event: AuditEventInput): AuditEventRow {
    const appendTxn = this.db.transaction(() => {
      const timestamp = new Date().toISOString();
      const prevHash = this.lastHash();
      const previousAnchor = this.readAnchor();
      const { count } = this.db.prepare("SELECT COUNT(*) AS count FROM audit_events").get() as { count: number };
      if (!previousAnchor || previousAnchor.headHash !== prevHash || previousAnchor.rowCount !== count) {
        throw new Error("Audit anchor missing, invalid or mismatched. Restore a trusted database and anchor before appending.");
      }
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

      const lastCheckpointId =
        id % CHECKPOINT_INTERVAL === 0 ? id : (previousAnchor.lastCheckpointId);

      return {
        id,
        timestamp,
        ...event,
        evidenceSha256: evidenceSha256 ?? undefined,
        prevHash,
        entryHash,
        rowCount: count + 1,
        lastCheckpointId,
        writeCheckpoint: id % CHECKPOINT_INTERVAL === 0,
        legacyWatermarkId: previousAnchor.legacyWatermarkId,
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
    const row: AuditEventRow = {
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
    for (const listener of this.appendListeners) {
      try {
        listener({ ...row });
      } catch {
        // The event is already recorded; observers cannot undo or block it.
      }
    }
    return row;
  }

  tail(limit = 50): AuditEventRow[] {
    const safeLimit = clampLimit(limit);
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id DESC LIMIT ?")
      .all(safeLimit) as AuditSqlRow[];
    return rows.map(mapAuditRow);
  }

  /**
   * Filtered, newest-first page of events. Paging is keyed on the event id, so
   * events appended between pages cause neither gaps nor duplicates. With no
   * filters the events are the same as `tail(limit)`.
   */
  query(options: AuditQueryOptions = {}): AuditQueryResult {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.outcome !== undefined) {
      const outcomes = [options.outcome].flat() as AuditOutcome[];
      if (outcomes.some((outcome) => !AUDIT_OUTCOMES.includes(outcome))) {
        throw new AuditQueryError(`outcome must be one of ${AUDIT_OUTCOMES.join(", ")}.`);
      }
      if (outcomes.length > 0) {
        clauses.push(`outcome IN (${outcomes.map(() => "?").join(", ")})`);
        params.push(...outcomes);
      }
    }
    if (options.toolName) {
      clauses.push("instr(lower(tool_name), lower(?)) > 0");
      params.push(options.toolName);
    }
    if (options.sessionId) {
      clauses.push("session_id = ?");
      params.push(options.sessionId);
    }
    if (options.agentId) {
      clauses.push("agent_id = ?");
      params.push(options.agentId);
    }
    if (options.search) {
      const search = options.search;
      clauses.push(
        `(${SEARCH_COLUMNS.map((column) => `instr(lower(${column}), lower(?)) > 0`).join(" OR ")})`
      );
      params.push(...SEARCH_COLUMNS.map(() => search));
    }
    if (options.since) {
      clauses.push("timestamp >= ?");
      params.push(isoBound(options.since, "since"));
    }
    if (options.until) {
      clauses.push("timestamp <= ?");
      params.push(isoBound(options.until, "until"));
    }
    if (
      options.cursor !== undefined &&
      (!Number.isSafeInteger(options.cursor) || options.cursor < 1)
    ) {
      throw new AuditQueryError("cursor must be a positive integer.");
    }

    const where = (conditions: string[]): string =>
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = clampLimit(options.limit ?? DEFAULT_QUERY_LIMIT);
    const cursor = options.cursor;
    // One transaction, so the count and the page describe the same moment.
    const { total, rows } = this.db.transaction(() => ({
      total: (
        this.db
          .prepare(`SELECT COUNT(*) AS count FROM audit_events ${where(clauses)}`)
          .get(...params) as { count: number }
      ).count,
      // One extra row tells whether older matches remain.
      rows: this.db
        .prepare(
          `SELECT * FROM audit_events ${where(
            cursor === undefined ? clauses : [...clauses, "id < ?"]
          )} ORDER BY id DESC LIMIT ?`
        )
        .all(...params, ...(cursor === undefined ? [] : [cursor]), limit + 1) as AuditSqlRow[],
    }))();
    const hasMore = rows.length > limit;
    const events = rows.slice(0, limit).map(mapAuditRow);
    return { events, total, nextCursor: hasMore ? events.at(-1)!.id : null, hasMore };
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
      if (!anchor || anchor.rowCount !== 0 || anchor.headHash !== GENESIS_HASH) {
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
