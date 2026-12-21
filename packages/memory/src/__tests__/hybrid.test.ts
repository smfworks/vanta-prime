import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PolicyEngine, loadDefaultSettings } from "@vanta-prime/policy";
import { MemoryStore } from "../store.js";
import { cosineSimilarity, reciprocalRankFusion } from "../vector.js";

let dir: string;
let store: MemoryStore;

function embed(text: string): number[] {
  const lower = text.toLowerCase();
  return [
    lower.includes("alpha") ? 1 : 0,
    lower.includes("bravo") ? 1 : 0,
    lower.includes("charlie") ? 1 : 0,
    lower.includes("delta") ? 1 : 0,
  ];
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-memory-hybrid-"));
});

afterEach(() => {
  store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("hybrid memory retrieval", () => {
  it("combines keyword and vector scores with reciprocal rank fusion", async () => {
    store = new MemoryStore(dir, new PolicyEngine(loadDefaultSettings(dir)), {
      embedder: embed,
      enableSqliteVec: false,
    });
    await store.appendTurn({
      sessionId: "sess-hybrid",
      agentId: "tester",
      role: "user",
      content: "alpha keyword only",
      timestamp: "2026-01-01T00:00:00.000Z",
    });
    await store.appendTurn({
      sessionId: "sess-hybrid",
      agentId: "tester",
      role: "assistant",
      content: "bravo semantic neighbor",
      timestamp: "2026-01-01T00:00:01.000Z",
    });
    await store.appendTurn({
      sessionId: "sess-hybrid",
      agentId: "tester",
      role: "user",
      content: "charlie unrelated",
      timestamp: "2026-01-01T00:00:02.000Z",
    });

    const hits = await store.searchSessionsHybrid("alpha bravo", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((hit) => hit.snippet.includes("alpha") || hit.snippet.includes("bravo"))).toBe(
      true
    );
    expect(hits[0]?.fusedScore).toBeGreaterThan(0);
    expect(store.sqliteVecStatus().backend).toBe("js-cosine");
  });

  it("degrades cleanly to FTS when sqlite-vec is absent and no embedder is set", async () => {
    store = new MemoryStore(dir, new PolicyEngine(loadDefaultSettings(dir)), {
      enableSqliteVec: true,
    });
    await store.appendTurn({
      sessionId: "sess-fts",
      agentId: "tester",
      role: "user",
      content: "hello hybrid fallback",
      timestamp: "2026-01-01T00:00:00.000Z",
    });
    const status = store.sqliteVecStatus();
    expect(status.available === true || status.backend === "js-cosine").toBe(true);
    const hits = await store.searchSessionsHybrid("hello hybrid", 5);
    expect(hits[0]?.sessionId).toBe("sess-fts");
    expect(store.searchSessions("hello hybrid")[0]?.sessionId).toBe("sess-fts");
  });

  it("computes deterministic cosine similarity and RRF scores", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    const fused = reciprocalRankFusion([
      [
        { id: 1, rank: 1 },
        { id: 2, rank: 2 },
      ],
      [
        { id: 2, rank: 1 },
        { id: 3, rank: 2 },
      ],
    ]);
    expect((fused.get(2) ?? 0) > (fused.get(1) ?? 0)).toBe(true);
  });
});
