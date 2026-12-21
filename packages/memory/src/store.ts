import fs from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";
import {
  enforceSelfModifyGate,
  hashSelfModifyArgs,
  readFileWithinRoot,
  stageAndCommitWithinRoot,
  type PolicyEngine,
  type SelfModifyTicket,
} from "@vanta-prime/policy";
import {
  SnapshotStore,
  readWorkspaceFileBytes,
} from "@vanta-prime/verify";
import {
  formatMemoryProvenanceHeader,
  verifyMemoryNoteContent,
} from "./content.js";

export interface SessionTurnRecord {
  sessionId: string;
  agentId: string;
  role: "user" | "assistant" | "tool";
  content: string;
  timestamp: string;
}

export interface SearchHit {
  sessionId: string;
  role: string;
  timestamp: string;
  snippet: string;
  rank: number;
}

export interface MemoryStoreOptions {
  /** Override the SQLite path (defaults to <workspaceRoot>/vanta.db). */
  dbPath?: string;
  snapshots?: SnapshotStore;
}

const QUERY_STOP_WORDS = new Set([
  "the", "and", "for", "with", "what", "when", "where", "which", "who",
  "how", "why", "is", "are", "was", "were", "of", "to", "in", "on", "a",
  "an", "do", "does", "did", "be", "been", "this", "that", "these", "those",
  "our", "your", "their", "it", "its", "from", "by", "or", "not", "can",
  "could", "should", "would", "about", "if", "then", "than", "so", "we",
  "you", "they", "i", "there", "here", "have", "has", "had",
]);

function sanitizeFtsQuery(query: string): string | null {
  const tokens = (query.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) ?? []).filter(
    (t) => t.length >= 2
  );
  if (tokens.length === 0) return null;
  const meaningful = tokens.filter((t) => !QUERY_STOP_WORDS.has(t));
  const chosen = meaningful.length > 0 ? meaningful : tokens;
  return [...new Set(chosen)]
    .slice(0, 12)
    .map((t) => `"${t}"`)
    .join(" OR ");
}

function safeSessionFileName(sessionId: string): string {
  const cleaned = sessionId.replace(/[^A-Za-z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error("Invalid session id");
  }
  return cleaned;
}

/**
 * Canonical transcript storage: append-only JSONL files per session, plus
 * MEMORY.md and notes/YYYY-MM-DD.md for durable notes, indexed in SQLite FTS5.
 */
export class MemoryStore {
  private readonly db: Database.Database;
  private readonly sessionsDir: string;
  private readonly notesDir: string;
  private readonly memoryFile: string;
  private readonly snapshots: SnapshotStore;

  constructor(
    private readonly workspaceRoot: string,
    private readonly policy: PolicyEngine,
    options: MemoryStoreOptions = {}
  ) {
    this.sessionsDir = path.resolve(workspaceRoot, "sessions");
    this.notesDir = path.resolve(workspaceRoot, "notes");
    this.memoryFile = path.resolve(workspaceRoot, "MEMORY.md");
    this.snapshots =
      options.snapshots ??
      new SnapshotStore({
        workspaceRoot: path.resolve(workspaceRoot),
        auditLog: policy.getAuditLog(),
      });

    const dbPath = options.dbPath ?? path.resolve(workspaceRoot, "vanta.db");
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS session_turns_fts USING fts5(
        content,
        session_id UNINDEXED,
        role UNINDEXED,
        timestamp UNINDEXED,
        content='session_turns',
        content_rowid='id',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS session_turns_ai AFTER INSERT ON session_turns BEGIN
        INSERT INTO session_turns_fts(rowid, content, session_id, role, timestamp)
        VALUES (new.id, new.content, new.session_id, new.role, new.timestamp);
      END;

      CREATE TRIGGER IF NOT EXISTS session_turns_ad AFTER DELETE ON session_turns BEGIN
        INSERT INTO session_turns_fts(session_turns_fts, rowid, content, session_id, role, timestamp)
        VALUES ('delete', old.id, old.content, old.session_id, old.role, old.timestamp);
      END;

      CREATE TRIGGER IF NOT EXISTS session_turns_au AFTER UPDATE ON session_turns BEGIN
        INSERT INTO session_turns_fts(session_turns_fts, rowid, content, session_id, role, timestamp)
        VALUES ('delete', old.id, old.content, old.session_id, old.role, old.timestamp);
        INSERT INTO session_turns_fts(rowid, content, session_id, role, timestamp)
        VALUES (new.id, new.content, new.session_id, new.role, new.timestamp);
      END;
    `);
  }

  async appendTurn(record: SessionTurnRecord): Promise<void> {
    await fs.mkdir(this.sessionsDir, { recursive: true });
    const fileName = safeSessionFileName(record.sessionId);
    const filePath = path.join(this.sessionsDir, `${fileName}.jsonl`);
    await fs.appendFile(filePath, `${JSON.stringify(record)}\n`, "utf8");

    this.db
      .prepare(
        `INSERT INTO session_turns (session_id, agent_id, role, content, timestamp)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        record.sessionId,
        record.agentId,
        record.role,
        record.content,
        record.timestamp
      );
  }

  searchSessions(query: string, limit = 10): SearchHit[] {
    const ftsQuery = sanitizeFtsQuery(query);
    if (!ftsQuery) return [];
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));

    const rows = this.db
      .prepare(
        `SELECT session_id AS sessionId, role, timestamp,
                snippet(session_turns_fts, 0, '[', ']', '...', 18) AS snippet,
                bm25(session_turns_fts) AS rank
         FROM session_turns_fts
         WHERE session_turns_fts MATCH ?
         ORDER BY rank
         LIMIT ?`
      )
      .all(ftsQuery, safeLimit) as SearchHit[];
    return rows;
  }

  async readMemory(): Promise<string> {
    try {
      return await fs.readFile(this.memoryFile, "utf8");
    } catch {
      return "";
    }
  }

  async writeMemoryNote(params: {
    agentId: string;
    sessionId: string;
    target: "curated" | "daily";
    heading: string;
    content: string;
    regulatoryMode: boolean;
    /** Runtime already evaluated memory_write and any operator approval. */
    skipPolicy?: boolean;
    verificationTicket?: SelfModifyTicket;
    proposalArgs?: Record<string, unknown>;
    proposalId?: string;
  }): Promise<{
    written: boolean;
    path?: string;
    blockedReason?: string;
    code?: string;
    snapshotId?: string;
  }> {
    const today = new Date().toISOString().slice(0, 10);
    const relPath =
      params.target === "curated"
        ? "MEMORY.md"
        : path.join("notes", `${today}.md`);

    if (!params.skipPolicy) {
      const verdict = await this.policy.evaluate({
        agentId: params.agentId,
        sessionId: params.sessionId,
        toolName: "memory_write",
        requiredCapability: "memory.autoPersist",
        args: { path: relPath, target: params.target },
        backend: "local",
        regulatoryMode: params.regulatoryMode,
      });

      if (verdict.action === "block") {
        return {
          written: false,
          blockedReason: verdict.blockedBy?.reason ?? "Blocked by policy",
        };
      }
      if (verdict.action === "require_approval") {
        return {
          written: false,
          blockedReason:
            verdict.approval?.summary ??
            "Operator approval required to write memory",
        };
      }
    }

    const contentCheck = verifyMemoryNoteContent(params.heading, params.content);
    if (!contentCheck.passed) {
      return {
        written: false,
        blockedReason: contentCheck.reason ?? "Memory note failed content checks.",
      };
    }

    const proposalArgs = params.proposalArgs ?? {
      target: params.target,
      heading: params.heading,
      content: params.content,
    };
    const gate = enforceSelfModifyGate({
      ticket: params.verificationTicket,
      argsSha256: hashSelfModifyArgs(proposalArgs),
      audit: this.policy.getAuditLog(),
      sessionId: params.sessionId,
      agentId: params.agentId,
      toolName: "memory_write",
    });
    if (!gate.ok) {
      return { written: false, blockedReason: gate.reason, code: gate.code };
    }

    const timestamp = new Date().toISOString();
    const provenance = formatMemoryProvenanceHeader({
      sessionId: params.sessionId,
      proposalId: params.proposalId ?? gate.ticket.proposalId,
      timestamp,
    });
    const entry = `\n## ${params.heading} (${timestamp})\n${provenance}\n${params.content.trim()}\n`;

    const existing = await readFileWithinRoot(this.workspaceRoot, relPath);
    if (!existing.ok) {
      return { written: false, blockedReason: existing.reason };
    }
    const nextContent = `${existing.content ?? ""}${entry}`;
    const beforeBytes = readWorkspaceFileBytes(this.workspaceRoot, relPath);
    const writeResult = await stageAndCommitWithinRoot(
      this.workspaceRoot,
      relPath,
      nextContent
    );
    if (!writeResult.ok) {
      return { written: false, blockedReason: writeResult.reason };
    }

    const snapshot = this.snapshots.takeSnapshot({
      path: relPath,
      beforeContent: beforeBytes,
      afterContent: nextContent,
      sessionId: params.sessionId,
      agentId: params.agentId,
      toolName: "memory_write",
      proposalId: params.proposalId ?? gate.ticket.proposalId,
    });
    return { written: true, path: relPath, snapshotId: snapshot.id };
  }

  async readDatedNotes(date: string): Promise<string> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
    try {
      return await fs.readFile(path.join(this.notesDir, `${date}.md`), "utf8");
    } catch {
      return "";
    }
  }

  close(): void {
    this.db.close();
  }
}
