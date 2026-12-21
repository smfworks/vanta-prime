import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type PersistedApprovalStatus =
  | "pending"
  | "approved"
  | "denied"
  | "expired"
  | "aborted";

export interface PersistedApproval {
  id: string;
  sessionId: string;
  toolName: string;
  capability: string | null;
  risk: string;
  backend: string | null;
  origin: string | null;
  argsJson: string;
  status: PersistedApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  reason: string | null;
}

export interface ApprovalInsert {
  id: string;
  sessionId: string;
  toolName: string;
  capability?: string | null;
  risk: string;
  backend?: string | null;
  origin?: string | null;
  argsJson: string;
  createdAt: string;
  expiresAt: string;
}

interface ApprovalSqlRow {
  id: string;
  session_id: string;
  tool_name: string;
  capability: string | null;
  risk: string;
  backend: string | null;
  origin: string | null;
  args_json: string;
  status: PersistedApprovalStatus;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  decided_by: string | null;
  reason: string | null;
}

function mapRow(row: ApprovalSqlRow): PersistedApproval {
  return {
    id: row.id,
    sessionId: row.session_id,
    toolName: row.tool_name,
    capability: row.capability,
    risk: row.risk,
    backend: row.backend,
    origin: row.origin,
    argsJson: row.args_json,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    reason: row.reason,
  };
}

export class ApprovalStore {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        capability TEXT,
        risk TEXT NOT NULL,
        backend TEXT,
        origin TEXT,
        args_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        decided_at TEXT,
        decided_by TEXT,
        reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
    `);
  }

  insertPending(row: ApprovalInsert): void {
    this.db
      .prepare(
        `INSERT INTO approvals
          (id, session_id, tool_name, capability, risk, backend, origin, args_json, status, created_at, expires_at, decided_at, decided_by, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL)`
      )
      .run(
        row.id,
        row.sessionId,
        row.toolName,
        row.capability ?? null,
        row.risk,
        row.backend ?? null,
        row.origin ?? null,
        row.argsJson,
        row.createdAt,
        row.expiresAt
      );
  }

  updateDecision(
    id: string,
    status: Exclude<PersistedApprovalStatus, "pending">,
    decidedBy: string,
    reason: string,
    decidedAt = new Date().toISOString()
  ): void {
    this.db
      .prepare(
        `UPDATE approvals
         SET status = ?, decided_at = ?, decided_by = ?, reason = ?
         WHERE id = ?`
      )
      .run(status, decidedAt, decidedBy, reason, id);
  }

  get(id: string): PersistedApproval | undefined {
    const row = this.db
      .prepare("SELECT * FROM approvals WHERE id = ?")
      .get(id) as ApprovalSqlRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  listByStatus(status: PersistedApprovalStatus): PersistedApproval[] {
    const rows = this.db
      .prepare("SELECT * FROM approvals WHERE status = ? ORDER BY created_at ASC")
      .all(status) as ApprovalSqlRow[];
    return rows.map(mapRow);
  }

  /**
   * Mark leftover pending rows from a previous process as expired.
   * Returns the rows that were still pending.
   */
  expirePendingFromRestart(
    decidedAt = new Date().toISOString()
  ): PersistedApproval[] {
    const expireTxn = this.db.transaction((): PersistedApproval[] => {
      const pending = this.listByStatus("pending");
      if (pending.length === 0) return [];
      this.db
        .prepare(
          `UPDATE approvals
           SET status = 'expired', decided_at = ?, decided_by = 'gateway', reason = 'gateway_restarted'
           WHERE status = 'pending'`
        )
        .run(decidedAt);
      return pending.map((row) => ({
        ...row,
        status: "expired" as const,
        decidedAt,
        decidedBy: "gateway",
        reason: "gateway_restarted",
      }));
    });
    return expireTxn();
  }

  close(): void {
    this.db.close();
  }
}
