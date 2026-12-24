import { SessionOwnership } from "./sessionOwnership.js";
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
import { assertValidSessionId } from "./sessionId.js";
import {
  DEFAULT_HISTORY_BUDGET,
  selectHistoryTurns,
  type CompactionCheckpointRecord,
  type HistoryBudget,
  type HistoryMessage,
} from "./history.js";
import {
  cosineSimilarity,
  decodeEmbedding,
  encodeEmbedding,
  reciprocalRankFusion,
  tryLoadSqliteVec,
  type HybridSearchHit,
  type MemoryEmbedder,
  type SqliteVecStatus,
} from "./vector.js";

export interface SessionTurnRecord {
  routine?: boolean;
  cancelled?: boolean;
  runId?: string;
  trace?: string[];
  botId?: string;
  sessionId: string;
  agentId: string;
  role: "user" | "assistant" | "tool";
  content: string;
  timestamp: string;
  toolName?: string;
  verdict?: string;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  turnCount: number;
  updatedAt: string;
  lastPreview: string;
}

export interface TranscriptPage {
  sessionId: string;
  entries: SessionTurnRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface SearchHit {
  sessionId: string;
  role: string;
  timestamp: string;
  snippet: string;
  rank: number;
}

export interface MemoryStoreOptions {
  botId?: string;
  /** Override the SQLite path (defaults to <workspaceRoot>/vanta.db). */
  dbPath?: string;
  snapshots?: SnapshotStore;
  /** Optional embedder used by hybrid retrieval. Tests inject a deterministic stub. */
  embedder?: MemoryEmbedder;
  /** When false, skip attempting to load sqlite-vec. Defaults to true. */
  enableSqliteVec?: boolean;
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

function snippet(text: string, max = 80): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max - 1)}…`;
}

function parseTurnLine(line: string, sessionId: string): SessionTurnRecord | null {
  try {
    const parsed = JSON.parse(line) as Partial<SessionTurnRecord>;
    if (
      typeof parsed.role !== "string" ||
      typeof parsed.content !== "string" ||
      typeof parsed.timestamp !== "string"
    ) {
      return null;
    }
    const role =
      parsed.role === "user" || parsed.role === "assistant" || parsed.role === "tool"
        ? parsed.role
        : null;
    if (!role) return null;
    const record: SessionTurnRecord = {
      botId: typeof parsed.botId === "string" ? parsed.botId : undefined,
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : sessionId,
      agentId: typeof parsed.agentId === "string" ? parsed.agentId : "primary",
      role,
      content: parsed.content,
      timestamp: parsed.timestamp,
    };
    if (parsed.routine === true) record.routine = true;
    if (parsed.cancelled === true) record.cancelled = true;
    if (typeof parsed.runId === "string") record.runId = parsed.runId;
    if (Array.isArray(parsed.trace)) {
      record.trace = parsed.trace.filter((s) => typeof s === "string").slice(0, 100);
    }
    if (typeof parsed.toolName === "string") record.toolName = parsed.toolName;
    if (typeof parsed.verdict === "string") record.verdict = parsed.verdict;
    return record;
  } catch {
    return null;
  }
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
  private embedder?: MemoryEmbedder;
  readonly ownership?: SessionOwnership;
  private readonly sqliteVec: SqliteVecStatus;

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
    this.embedder = options.embedder;
    this.sqliteVec =
      options.enableSqliteVec === false
        ? {
            available: false,
            backend: "js-cosine",
            reason: "sqlite-vec loading disabled.",
          }
        : tryLoadSqliteVec(this.db);
    this.initSchema();
    if (options.botId) this.ownership = new SessionOwnership(this.db, options.botId);
  }

  sqliteVecStatus(): SqliteVecStatus {
    return { ...this.sqliteVec };
  }

  setEmbedder(embedder: MemoryEmbedder | undefined): void {
    this.embedder = embedder;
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

      CREATE TABLE IF NOT EXISTS session_turn_embeddings (
        turn_id INTEGER PRIMARY KEY,
        dim INTEGER NOT NULL,
        embedding BLOB NOT NULL
      );
    `);
  }

  private sessionFilePath(sessionId: string): string {
    this.ownership?.require(sessionId);
    const safeId = assertValidSessionId(sessionId);
    const filePath = path.resolve(this.sessionsDir, `${safeId}.jsonl`);
    const relative = path.relative(this.sessionsDir, filePath);
    if (
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      relative.includes(path.sep)
    ) {
      throw new Error("Invalid session id");
    }
    return filePath;
  }

  private async redactTurnContent(record: SessionTurnRecord): Promise<string> {
    const redacted = await this.policy.redactOutput(
      {
        agentId: record.agentId,
        sessionId: record.sessionId,
        toolName: "memory.appendTurn",
        args: {},
        backend: "local",
        regulatoryMode: false,
      },
      record.content
    );
    return redacted.output;
  }

  async appendTurn(record: SessionTurnRecord): Promise<void> {
    const sessionId = assertValidSessionId(record.sessionId);
    await fs.mkdir(this.sessionsDir, { recursive: true });
    const filePath = this.sessionFilePath(sessionId);
    const persisted: SessionTurnRecord = {
      ...record,
      ...(this.ownership ? { botId: this.ownership.botId } : {}),
      sessionId,
      content: await this.redactTurnContent({ ...record, sessionId }),
    };
    await fs.appendFile(filePath, `${JSON.stringify(persisted)}\n`, "utf8");

    const inserted = this.db
      .prepare(
        `INSERT INTO session_turns (session_id, agent_id, role, content, timestamp)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        persisted.sessionId,
        persisted.agentId,
        persisted.role,
        persisted.content,
        persisted.timestamp
      );
    await this.indexEmbedding(Number(inserted.lastInsertRowid), persisted.content);
  }

  async indexEmbedding(turnId: number, content: string): Promise<void> {
    if (!this.embedder) return;
    try {
      const vector = await this.embedder(content);
      if (!vector.length) return;
      this.db
        .prepare(
          `INSERT OR REPLACE INTO session_turn_embeddings (turn_id, dim, embedding)
           VALUES (?, ?, ?)`
        )
        .run(turnId, vector.length, encodeEmbedding(vector));
    } catch {
      // Hybrid retrieval degrades to FTS when embedding generation fails.
    }
  }

  async readTranscript(sessionId: string): Promise<SessionTurnRecord[]> {
    const safeId = assertValidSessionId(sessionId);
    const filePath = this.sessionFilePath(safeId);
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const entries: SessionTurnRecord[] = [];
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        const parsed = parseTurnLine(line, safeId);
        if (parsed) entries.push(parsed);
      }
      if (entries.length > 0) return entries;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw err;
    }

    const rows = this.db
      .prepare(
        `SELECT session_id AS sessionId, agent_id AS agentId, role, content, timestamp
         FROM session_turns
         WHERE session_id = ?
         ORDER BY id ASC`
      )
      .all(safeId) as SessionTurnRecord[];
    return rows;
  }

  async getTranscript(
    sessionId: string,
    options: { limit?: number; offset?: number } = {}
  ): Promise<TranscriptPage> {
    const safeId = assertValidSessionId(sessionId);
    const entries = await this.readTranscript(safeId);
    const offset =
      typeof options.offset === "number" && Number.isFinite(options.offset)
        ? Math.max(0, Math.floor(options.offset))
        : 0;
    const limit =
      typeof options.limit === "number" && Number.isFinite(options.limit)
        ? Math.max(1, Math.min(1000, Math.floor(options.limit)))
        : entries.length;
    return {
      sessionId: safeId,
      entries: entries.slice(offset, offset + limit),
      total: entries.length,
      limit,
      offset,
    };
  }

  private compactionFilePath(sessionId: string): string {
    this.ownership?.require(sessionId);
    const safeId = assertValidSessionId(sessionId);
    const filePath = path.resolve(this.sessionsDir, `${safeId}.compaction.json`);
    const relative = path.relative(this.sessionsDir, filePath);
    if (
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      relative.includes(path.sep)
    ) {
      throw new Error("Invalid session id");
    }
    return filePath;
  }

  async readCompactionCheckpoint(
    sessionId: string
  ): Promise<CompactionCheckpointRecord | null> {
    const filePath = this.compactionFilePath(sessionId);
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<CompactionCheckpointRecord>;
      if (
        parsed.version !== 1 ||
        typeof parsed.summary !== "string" ||
        typeof parsed.compactedThrough !== "number"
      ) {
        return null;
      }
      return {
        version: 1,
        botId: typeof parsed.botId === "string" ? parsed.botId : undefined,
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : sessionId,
        compactedThrough: Math.max(0, Math.floor(parsed.compactedThrough)),
        recentTurnCount:
          typeof parsed.recentTurnCount === "number"
            ? Math.max(1, Math.floor(parsed.recentTurnCount))
            : 6,
        summary: parsed.summary,
        createdAt:
          typeof parsed.createdAt === "string"
            ? parsed.createdAt
            : new Date().toISOString(),
      };
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      return null;
    }
  }

  /**
   * Persist a compaction checkpoint beside the transcript. The JSONL file is
   * never rewritten; checkpoints are additive provenance only.
   */
  async writeCompactionCheckpoint(checkpoint: CompactionCheckpointRecord): Promise<void> {
    const sessionId = assertValidSessionId(checkpoint.sessionId);
    if (this.ownership) checkpoint = { ...checkpoint, botId: this.ownership.botId };
    await fs.mkdir(this.sessionsDir, { recursive: true });
    const filePath = this.compactionFilePath(sessionId);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, `${JSON.stringify(checkpoint, null, 2)}\n`, "utf8");
    await fs.rename(tmpPath, filePath);
  }

  async loadHistory(
    sessionId: string,
    budget: Partial<HistoryBudget> = DEFAULT_HISTORY_BUDGET,
    currentUserMessage?: string
  ): Promise<HistoryMessage[]> {
    const turns = await this.readTranscript(sessionId);
    const checkpoint = await this.readCompactionCheckpoint(sessionId);
    if (checkpoint && checkpoint.compactedThrough > 0) {
      const recent = turns.slice(checkpoint.compactedThrough);
      const history: HistoryMessage[] = [{ role: "user", content: checkpoint.summary }];
      for (const turn of recent) {
        if (turn.role !== "user" && turn.role !== "assistant") continue;
        history.push({ role: turn.role, content: turn.content });
      }
      if (
        currentUserMessage !== undefined &&
        history.length > 0 &&
        history[history.length - 1]?.role === "user" &&
        history[history.length - 1]?.content === currentUserMessage
      ) {
        history.pop();
      }
      return history;
    }
    return selectHistoryTurns(turns, budget, currentUserMessage);
  }

  /**
   * Read persisted session turns for runtime history. Read failures are
   * non-fatal and return an empty list so a turn can still proceed.
   */
  async readSessionTurns(
    sessionId: string,
    opts: { limit?: number; maxChars?: number } = {}
  ): Promise<SessionTurnRecord[]> {
    try {
      const turns = await this.readTranscript(sessionId);
      const limit =
        typeof opts.limit === "number" && Number.isFinite(opts.limit)
          ? Math.max(0, Math.floor(opts.limit))
          : turns.length;
      const maxChars =
        typeof opts.maxChars === "number" && Number.isFinite(opts.maxChars)
          ? Math.max(0, Math.floor(opts.maxChars))
          : Number.POSITIVE_INFINITY;
      const selected: SessionTurnRecord[] = [];
      let chars = 0;
      for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i]!;
        if (selected.length >= limit) break;
        const nextChars = chars + turn.content.length;
        if (selected.length > 0 && nextChars > maxChars) break;
        selected.push(turn);
        chars = nextChars;
      }
      return selected.reverse();
    } catch {
      return [];
    }
  }

  listSessions(limit = 50): SessionSummary[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT session_id AS sessionId,
                COUNT(*) AS turnCount,
                MAX(timestamp) AS updatedAt
         FROM session_turns
         GROUP BY session_id
         ORDER BY updatedAt DESC
         LIMIT ?`
      )
      .all(safeLimit) as Array<{
      sessionId: string;
      turnCount: number;
      updatedAt: string;
    }>;

    const firstUser = this.db.prepare(
      `SELECT content FROM session_turns
       WHERE session_id = ? AND role = 'user'
       ORDER BY id ASC LIMIT 1`
    );
    const lastTurn = this.db.prepare(
      `SELECT content FROM session_turns
       WHERE session_id = ?
       ORDER BY id DESC LIMIT 1`
    );

    return rows.map((row) => {
      const first = firstUser.get(row.sessionId) as { content: string } | undefined;
      const last = lastTurn.get(row.sessionId) as { content: string } | undefined;
      const titleSource = first?.content?.trim() || row.sessionId;
      return {
        sessionId: row.sessionId,
        title: snippet(titleSource),
        turnCount: row.turnCount,
        updatedAt: row.updatedAt,
        lastPreview: snippet(last?.content ?? "", 120),
      };
    });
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

  async searchSessionsHybrid(query: string, limit = 10): Promise<HybridSearchHit[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const ftsHits = this.searchSessionsWithIds(query, Math.max(safeLimit * 4, 20));
    const vectorHits = await this.searchVectors(query, Math.max(safeLimit * 4, 20));

    if (vectorHits.length === 0) {
      return ftsHits.slice(0, safeLimit).map((hit, index) => ({
        sessionId: hit.sessionId,
        role: hit.role,
        timestamp: hit.timestamp,
        snippet: hit.snippet,
        rank: hit.rank,
        ftsRank: index + 1,
        fusedScore: 1 / (60 + index + 1),
      }));
    }

    const fused = reciprocalRankFusion([
      ftsHits.map((hit, index) => ({ id: hit.id, rank: index + 1 })),
      vectorHits.map((hit, index) => ({ id: hit.id, rank: index + 1 })),
    ]);

    const byId = new Map<
      number,
      (typeof ftsHits)[number] | (typeof vectorHits)[number]
    >();
    for (const hit of [...ftsHits, ...vectorHits]) {
      if (!byId.has(hit.id)) byId.set(hit.id, hit);
    }

    return [...fused.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, safeLimit)
      .map(([id, fusedScore]) => {
        const hit = byId.get(id)!;
        const ftsIndex = ftsHits.findIndex((item) => item.id === id);
        const vector = vectorHits.find((item) => item.id === id);
        return {
          sessionId: hit.sessionId,
          role: hit.role,
          timestamp: hit.timestamp,
          snippet: hit.snippet,
          rank: hit.rank,
          ...(ftsIndex >= 0 ? { ftsRank: ftsIndex + 1 } : {}),
          ...(vector ? { vectorScore: vector.vectorScore } : {}),
          fusedScore,
        };
      });
  }

  private searchSessionsWithIds(
    query: string,
    limit: number
  ): Array<SearchHit & { id: number }> {
    const ftsQuery = sanitizeFtsQuery(query);
    if (!ftsQuery) return [];
    return this.db
      .prepare(
        `SELECT session_turns.id AS id, session_turns_fts.session_id AS sessionId,
                session_turns_fts.role AS role, session_turns_fts.timestamp AS timestamp,
                snippet(session_turns_fts, 0, '[', ']', '...', 18) AS snippet,
                bm25(session_turns_fts) AS rank
         FROM session_turns_fts
         JOIN session_turns ON session_turns.id = session_turns_fts.rowid
         WHERE session_turns_fts MATCH ?
         ORDER BY rank
         LIMIT ?`
      )
      .all(ftsQuery, limit) as Array<SearchHit & { id: number }>;
  }

  private async searchVectors(
    query: string,
    limit: number
  ): Promise<Array<SearchHit & { id: number; vectorScore: number }>> {
    if (!this.embedder) return [];
    let queryVec: readonly number[];
    try {
      queryVec = await this.embedder(query);
    } catch {
      return [];
    }
    if (!queryVec.length) return [];

    if (this.sqliteVec.available) {
      const vecHits = this.searchSqliteVec(queryVec, limit);
      if (vecHits.length > 0) return vecHits;
    }

    const rows = this.db
      .prepare(
        `SELECT e.turn_id AS id, e.embedding AS embedding,
                t.session_id AS sessionId, t.role AS role, t.timestamp AS timestamp,
                t.content AS content
         FROM session_turn_embeddings e
         JOIN session_turns t ON t.id = e.turn_id`
      )
      .all() as Array<{
      id: number;
      embedding: Buffer;
      sessionId: string;
      role: string;
      timestamp: string;
      content: string;
    }>;

    return rows
      .map((row) => {
        const score = cosineSimilarity(queryVec, decodeEmbedding(row.embedding));
        return {
          id: row.id,
          sessionId: row.sessionId,
          role: row.role,
          timestamp: row.timestamp,
          snippet: snippet(row.content),
          rank: 1 - score,
          vectorScore: score,
        };
      })
      .sort((a, b) => b.vectorScore - a.vectorScore || a.id - b.id)
      .slice(0, limit);
  }

  private searchSqliteVec(
    queryVec: readonly number[],
    limit: number
  ): Array<SearchHit & { id: number; vectorScore: number }> {
    try {
      const rows = this.db
        .prepare(
          `SELECT e.turn_id AS id, e.embedding AS embedding,
                  t.session_id AS sessionId, t.role AS role, t.timestamp AS timestamp,
                  t.content AS content
           FROM session_turn_embeddings e
           JOIN session_turns t ON t.id = e.turn_id`
        )
        .all() as Array<{
        id: number;
        embedding: Buffer;
        sessionId: string;
        role: string;
        timestamp: string;
        content: string;
      }>;
      return rows
        .map((row) => {
          const decoded = decodeEmbedding(row.embedding);
          const distanceRow = this.db
            .prepare(`SELECT vec_distance_cosine(?, ?) AS distance`)
            .get(encodeEmbedding(queryVec), row.embedding) as
            { distance: number } | undefined;
          const score =
            distanceRow && Number.isFinite(distanceRow.distance)
              ? 1 - distanceRow.distance
              : cosineSimilarity(queryVec, decoded);
          return {
            id: row.id,
            sessionId: row.sessionId,
            role: row.role,
            timestamp: row.timestamp,
            snippet: snippet(row.content),
            rank: 1 - score,
            vectorScore: score,
          };
        })
        .sort((a, b) => b.vectorScore - a.vectorScore || a.id - b.id)
        .slice(0, limit);
    } catch {
      return [];
    }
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
    if (this.ownership) {
      this.ownership.require(params.sessionId);
      if (params.agentId !== this.ownership.botId)
        throw new Error("Memory scope mismatch");
    }
    const today = new Date().toISOString().slice(0, 10);
    const relPath =
      params.target === "curated" ? "MEMORY.md" : path.join("notes", `${today}.md`);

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
            verdict.approval?.summary ?? "Operator approval required to write memory",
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
