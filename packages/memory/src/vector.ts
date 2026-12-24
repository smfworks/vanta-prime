import type Database from "better-sqlite3";

export type MemoryEmbedder = (
  text: string
) => Promise<readonly number[]> | readonly number[];

export interface HybridSearchHit {
  botId?: string;
  sessionId: string;
  role: string;
  timestamp: string;
  snippet: string;
  rank: number;
  ftsRank?: number;
  vectorScore?: number;
  fusedScore: number;
}

export interface SqliteVecStatus {
  available: boolean;
  backend: "sqlite-vec" | "js-cosine";
  reason?: string;
}

const RRF_K = 60;

export function cosineSimilarity(
  left: readonly number[],
  right: readonly number[]
): number {
  const n = Math.min(left.length, right.length);
  if (n === 0) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < n; i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

export function reciprocalRankFusion(
  rankedLists: Array<Array<{ id: number; rank: number }>>,
  k = RRF_K
): Map<number, number> {
  const scores = new Map<number, number>();
  for (const list of rankedLists) {
    list.forEach((item, index) => {
      const rank = item.rank > 0 ? item.rank : index + 1;
      scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (k + rank));
    });
  }
  return scores;
}

export function encodeEmbedding(values: readonly number[]): Buffer {
  const buffer = Buffer.alloc(values.length * 4);
  for (let i = 0; i < values.length; i += 1) {
    buffer.writeFloatLE(values[i] ?? 0, i * 4);
  }
  return buffer;
}

export function decodeEmbedding(buffer: Buffer): number[] {
  const values: number[] = [];
  for (let offset = 0; offset + 4 <= buffer.length; offset += 4) {
    values.push(buffer.readFloatLE(offset));
  }
  return values;
}

/**
 * Attempts to load the optional sqlite-vec extension. Missing native binaries
 * never throw to callers; hybrid search falls back to JS cosine similarity.
 */
export function tryLoadSqliteVec(db: Database.Database): SqliteVecStatus {
  const candidates = [
    process.env.VANTA_SQLITE_VEC_PATH,
    "sqlite-vec",
  ].filter((value): value is string => Boolean(value && value.trim()));

  for (const candidate of candidates) {
    try {
      db.loadExtension(candidate);
      db.prepare("SELECT vec_version() AS version").get();
      return { available: true, backend: "sqlite-vec" };
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : "sqlite-vec unavailable";
      if (candidate === candidates[candidates.length - 1]) {
        return { available: false, backend: "js-cosine", reason };
      }
    }
  }
  return {
    available: false,
    backend: "js-cosine",
    reason: "sqlite-vec extension is not installed.",
  };
}
