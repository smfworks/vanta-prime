import fs from "node:fs";
import Database from "better-sqlite3";
import { chunkDocument } from "./chunker.js";
import {
  SOURCE_ID_REGEX,
  sha256Hex,
  type RetrievedChunk,
  type SourceChunk,
  type SourceRecord,
} from "./types.js";

export interface IngestTextParams {
  id: string;
  title: string;
  text: string;
  uri: string;
  version?: string;
  effectiveDate?: string;
  approvedBy: string;
  approvedAt?: string;
  kind?: SourceRecord["kind"];
  /** Optional provenance hash of the original bytes (e.g. a file on disk). */
  contentSha256?: string;
  /** Exact payload whose SHA-256 is stored as the source-level digest. */
  hashedContent?: string;
}

export interface IngestFileParams {
  id: string;
  title: string;
  filePath: string;
  uri?: string;
  version?: string;
  effectiveDate?: string;
  approvedBy: string;
  approvedAt?: string;
  kind?: SourceRecord["kind"];
}

export interface SearchOptions {
  limit?: number;
  /** Drop passages whose bm25 relevance score is below this threshold. */
  minScore?: number;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "what", "when", "where", "which", "who",
  "how", "why", "is", "are", "was", "were", "of", "to", "in", "on", "a",
  "an", "do", "does", "did", "be", "been", "this", "that", "these", "those",
  "our", "your", "their", "it", "its", "from", "by", "or", "not", "can",
  "could", "should", "would", "about", "if", "then", "than", "so", "we",
  "you", "they", "i", "there", "here", "have", "has", "had", "any", "all",
]);

/**
 * Builds a safe FTS5 MATCH expression from free-text input. Tokens are
 * stripped to [a-z0-9_-] and double-quoted so FTS operators cannot be
 * injected and malformed queries cannot throw.
 */
export function toFtsQuery(query: string): string | null {
  const tokens = (query.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) ?? []).filter(
    (t) => t.length >= 2
  );
  if (tokens.length === 0) return null;
  const meaningful = tokens.filter((t) => !STOP_WORDS.has(t));
  const chosen = meaningful.length > 0 ? meaningful : tokens;
  return [...new Set(chosen)]
    .slice(0, 12)
    .map((t) => `"${t}"`)
    .join(" OR ");
}

export class ValidatedSourceRegistry {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        uri TEXT NOT NULL,
        version TEXT NOT NULL DEFAULT '1',
        effective_date TEXT,
        sha256 TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        approved_at TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'local_corpus',
        hashed_content TEXT
      );

      CREATE TABLE IF NOT EXISTS source_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        location TEXT NOT NULL,
        text TEXT NOT NULL,
        sha256 TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_source_chunks_source ON source_chunks(source_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS source_chunks_fts USING fts5(
        text,
        chunk_id UNINDEXED,
        source_id UNINDEXED,
        tokenize = 'porter unicode61'
      );
    `);
    this.ensureHashedContentColumn();
  }

  private ensureHashedContentColumn(): void {
    const columns = this.db
      .prepare("PRAGMA table_info(sources)")
      .all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "hashed_content")) {
      this.db.exec("ALTER TABLE sources ADD COLUMN hashed_content TEXT");
    }
  }

  ingestText(params: IngestTextParams): { source: SourceRecord; chunkCount: number } {
    if (!SOURCE_ID_REGEX.test(params.id)) {
      throw new Error("Source id must match SRC-### (three or more digits).");
    }
    if (!params.title.trim()) throw new Error("title is required.");
    if (!params.approvedBy.trim()) throw new Error("approvedBy is required.");
    if (!params.uri.trim()) throw new Error("uri is required.");

    const record: SourceRecord = {
      id: params.id,
      title: params.title.trim(),
      uri: params.uri.trim(),
      version: params.version ?? "1",
      effectiveDate: params.effectiveDate,
      sha256: params.contentSha256 ?? sha256Hex(params.text),
      approvedBy: params.approvedBy.trim(),
      approvedAt: params.approvedAt ?? new Date().toISOString(),
      kind: params.kind ?? "local_corpus",
    };

    const chunks = chunkDocument(params.text);

    const txn = this.db.transaction(() => {
      // Remove any prior version of this source id (chunks + FTS rows).
      this.db
        .prepare(
          "DELETE FROM source_chunks_fts WHERE rowid IN (SELECT id FROM source_chunks WHERE source_id = ?)"
        )
        .run(params.id);
      this.db.prepare("DELETE FROM source_chunks WHERE source_id = ?").run(params.id);

      this.db
        .prepare(
          `INSERT INTO sources (id, title, uri, version, effective_date, sha256, approved_by, approved_at, kind, hashed_content)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             uri = excluded.uri,
             version = excluded.version,
             effective_date = excluded.effective_date,
             sha256 = excluded.sha256,
             approved_by = excluded.approved_by,
             approved_at = excluded.approved_at,
             kind = excluded.kind,
             hashed_content = excluded.hashed_content`
        )
        .run(
          record.id,
          record.title,
          record.uri,
          record.version,
          record.effectiveDate ?? null,
          record.sha256,
          record.approvedBy,
          record.approvedAt,
          record.kind,
          params.hashedContent ?? params.text
        );

      const insertChunk = this.db.prepare(
        "INSERT INTO source_chunks (source_id, chunk_index, location, text, sha256) VALUES (?, ?, ?, ?, ?)"
      );
      const insertFts = this.db.prepare(
        "INSERT INTO source_chunks_fts (rowid, text, chunk_id, source_id) VALUES (?, ?, ?, ?)"
      );

      for (const chunk of chunks) {
        const info = insertChunk.run(
          record.id,
          chunk.chunkIndex,
          chunk.location,
          chunk.text,
          chunk.sha256
        );
        insertFts.run(Number(info.lastInsertRowid), chunk.text, String(info.lastInsertRowid), record.id);
      }
    });

    txn();
    return { source: record, chunkCount: chunks.length };
  }

  ingestFile(params: IngestFileParams): { source: SourceRecord; chunkCount: number } {
    const raw = fs.readFileSync(params.filePath, "utf8");
    let text = raw;
    if (params.filePath.toLowerCase().endsWith(".json")) {
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        text = raw;
      }
    }
    const uri = params.uri ?? `file://${params.filePath}`;
    return this.ingestText({
      ...params,
      text,
      uri,
      contentSha256: sha256Hex(raw),
      hashedContent: raw,
    });
  }

  listSources(): SourceRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sources ORDER BY id ASC")
      .all() as Array<{
      id: string;
      title: string;
      uri: string;
      version: string;
      effective_date: string | null;
      sha256: string;
      approved_by: string;
      approved_at: string;
      kind: SourceRecord["kind"];
    }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      uri: r.uri,
      version: r.version,
      effectiveDate: r.effective_date ?? undefined,
      sha256: r.sha256,
      approvedBy: r.approved_by,
      approvedAt: r.approved_at,
      kind: r.kind,
    }));
  }

  getSource(id: string): SourceRecord | undefined {
    return this.listSources().find((s) => s.id === id);
  }

  removeSource(id: string): boolean {
    const txn = this.db.transaction((): boolean => {
      this.db
        .prepare(
          "DELETE FROM source_chunks_fts WHERE rowid IN (SELECT id FROM source_chunks WHERE source_id = ?)"
        )
        .run(id);
      this.db.prepare("DELETE FROM source_chunks WHERE source_id = ?").run(id);
      const info = this.db.prepare("DELETE FROM sources WHERE id = ?").run(id);
      return info.changes > 0;
    });
    return txn();
  }

  /**
   * Sanitized FTS5 retrieval ordered by bm25 rank.
   */
  search(query: string, options: SearchOptions = {}): RetrievedChunk[] {
    const ftsQuery = toFtsQuery(query);
    if (!ftsQuery) return [];
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 5)));
    const minScore = options.minScore ?? 0;

    const rows = this.db
      .prepare(
        `SELECT c.id, c.source_id, c.chunk_index, c.location, c.text, c.sha256 AS chunk_sha256,
                s.title, s.version, s.uri, s.sha256 AS source_sha256,
                -bm25(source_chunks_fts) AS score
         FROM source_chunks_fts
         JOIN source_chunks c ON c.id = source_chunks_fts.rowid
         JOIN sources s ON s.id = c.source_id
         WHERE source_chunks_fts MATCH ?
         ORDER BY bm25(source_chunks_fts)
         LIMIT ?`
      )
      .all(ftsQuery, limit) as Array<{
      id: number;
      source_id: string;
      chunk_index: number;
      location: string;
      text: string;
      chunk_sha256: string;
      title: string;
      version: string;
      uri: string;
      source_sha256: string;
      score: number;
    }>;

    return rows
      .filter((r) => r.score >= minScore)
      .map((r) => ({
        chunkId: r.id,
        sourceId: r.source_id,
        chunkIndex: r.chunk_index,
        location: r.location,
        text: r.text,
        sha256: r.chunk_sha256,
        title: r.title,
        version: r.version,
        uri: r.uri,
        sourceSha256: r.source_sha256,
        score: r.score,
      }));
  }

  /**
   * Recomputes chunk hashes and source-level SHA-256 digests to confirm the
   * index was not altered.
   */
  verifyIntegrity(sourceId?: string): {
    ok: boolean;
    checked: number;
    badChunkIds: number[];
    badSourceIds: string[];
  } {
    const rows = sourceId
      ? (this.db
          .prepare("SELECT id, text, sha256 FROM source_chunks WHERE source_id = ?")
          .all(sourceId) as Array<{ id: number; text: string; sha256: string }>)
      : (this.db.prepare("SELECT id, text, sha256 FROM source_chunks").all() as Array<{
          id: number;
          text: string;
          sha256: string;
        }>);

    const badChunkIds: number[] = [];
    for (const row of rows) {
      if (sha256Hex(row.text) !== row.sha256) badChunkIds.push(row.id);
    }

    const sourceRows = sourceId
      ? (this.db
          .prepare("SELECT id, sha256, hashed_content FROM sources WHERE id = ?")
          .all(sourceId) as Array<{
          id: string;
          sha256: string;
          hashed_content: string | null;
        }>)
      : (this.db
          .prepare("SELECT id, sha256, hashed_content FROM sources")
          .all() as Array<{
          id: string;
          sha256: string;
          hashed_content: string | null;
        }>);

    const badSourceIds: string[] = [];
    for (const source of sourceRows) {
      if (
        typeof source.hashed_content !== "string" ||
        sha256Hex(source.hashed_content) !== source.sha256
      ) {
        badSourceIds.push(source.id);
      }
    }

    return {
      ok: badChunkIds.length === 0 && badSourceIds.length === 0,
      checked: rows.length,
      badChunkIds,
      badSourceIds,
    };
  }

  close(): void {
    this.db.close();
  }
}
