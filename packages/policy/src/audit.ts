import crypto from "node:crypto";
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
}

export interface AuditEventRow extends AuditEventInput {
  id: number;
  timestamp: string;
  prevHash: string;
  entryHash: string;
}

const GENESIS_HASH = "0".repeat(64);

function computeEntryHash(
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
  }
): string {
  const canonical = JSON.stringify([
    prevHash,
    fields.timestamp,
    fields.sessionId,
    fields.agentId,
    fields.toolName,
    fields.hookId,
    fields.outcome,
    fields.code,
    fields.reason,
  ]);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Append-only SQLite audit log with hash chaining. Every policy decision is
 * recorded with prev_hash -> entry_hash so tampering breaks verifyChain().
 */
export class AuditLog {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initSchema();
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
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_events_time ON audit_events(id);
    `);
  }

  private lastHash(): string {
    const row = this.db
      .prepare("SELECT entry_hash FROM audit_events ORDER BY id DESC LIMIT 1")
      .get() as { entry_hash: string } | undefined;
    return row?.entry_hash ?? GENESIS_HASH;
  }

  append(event: AuditEventInput): AuditEventRow {
    const appendTxn = this.db.transaction((): AuditEventRow => {
      const timestamp = new Date().toISOString();
      const prevHash = this.lastHash();
      const code = event.code ?? null;
      const reason = event.reason ?? null;
      const entryHash = computeEntryHash(prevHash, {
        timestamp,
        sessionId: event.sessionId,
        agentId: event.agentId,
        toolName: event.toolName,
        hookId: event.hookId,
        outcome: event.outcome,
        code,
        reason,
      });

      const info = this.db
        .prepare(
          `INSERT INTO audit_events
            (timestamp, session_id, agent_id, tool_name, hook_id, outcome, code, reason, prev_hash, entry_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          timestamp,
          event.sessionId,
          event.agentId,
          event.toolName,
          event.hookId,
          event.outcome,
          code,
          reason,
          prevHash,
          entryHash
        );

      return {
        id: Number(info.lastInsertRowid),
        timestamp,
        ...event,
        prevHash,
        entryHash,
      };
    });

    return appendTxn();
  }

  tail(limit = 50): AuditEventRow[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id DESC LIMIT ?")
      .all(safeLimit) as Array<{
      id: number;
      timestamp: string;
      session_id: string;
      agent_id: string;
      tool_name: string;
      hook_id: string;
      outcome: AuditOutcome;
      code: string | null;
      reason: string | null;
      prev_hash: string;
      entry_hash: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      sessionId: r.session_id,
      agentId: r.agent_id,
      toolName: r.tool_name,
      hookId: r.hook_id,
      outcome: r.outcome,
      code: r.code ?? undefined,
      reason: r.reason ?? undefined,
      prevHash: r.prev_hash,
      entryHash: r.entry_hash,
    }));
  }

  /**
   * Recomputes the whole hash chain. Returns ok: false and the first broken
   * row id when an event was altered, removed, or reordered.
   */
  verifyChain(): { ok: boolean; count: number; brokenAt?: number } {
    const rows = this.db
      .prepare("SELECT * FROM audit_events ORDER BY id ASC")
      .all() as Array<{
      id: number;
      timestamp: string;
      session_id: string;
      agent_id: string;
      tool_name: string;
      hook_id: string;
      outcome: string;
      code: string | null;
      reason: string | null;
      prev_hash: string;
      entry_hash: string;
    }>;

    let prev = GENESIS_HASH;
    for (const row of rows) {
      if (row.prev_hash !== prev) {
        return { ok: false, count: rows.length, brokenAt: row.id };
      }
      const expected = computeEntryHash(row.prev_hash, {
        timestamp: row.timestamp,
        sessionId: row.session_id,
        agentId: row.agent_id,
        toolName: row.tool_name,
        hookId: row.hook_id,
        outcome: row.outcome,
        code: row.code,
        reason: row.reason,
      });
      if (expected !== row.entry_hash) {
        return { ok: false, count: rows.length, brokenAt: row.id };
      }
      prev = row.entry_hash;
    }
    return { ok: true, count: rows.length };
  }

  close(): void {
    this.db.close();
  }
}
