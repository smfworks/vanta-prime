import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ValidatedSourceRegistry,
  chunkDocument,
  sha256Hex,
  toFtsQuery,
} from "../index.js";

let dir: string;
let registry: ValidatedSourceRegistry;

const SAMPLE = `# Retention Standard

Records must be kept for seven years after the close of the fiscal year.

## Exceptions

Legal holds suspend destruction until the hold is released.
`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-sources-"));
  registry = new ValidatedSourceRegistry(path.join(dir, "sources.db"));
});

afterEach(() => {
  registry.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("chunker", () => {
  it("tracks Markdown heading paths and line ranges", () => {
    const chunks = chunkDocument(SAMPLE);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0].location).toContain("section: Retention Standard");
    expect(chunks[0].location).toContain("lines 1-");
    expect(chunks[1].location).toContain("Retention Standard > Exceptions");
    expect(chunks[0].sha256).toBe(sha256Hex(chunks[0].text));
  });

  it("splits long documents into bounded chunks", () => {
    const long = Array.from({ length: 80 }, (_, i) => `Paragraph ${i} about compliance evidence.`).join("\n\n");
    const chunks = chunkDocument(long, { maxChars: 300 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(400);
    }
  });
});

describe("FTS query sanitization", () => {
  it("quotes tokens and drops stop words", () => {
    expect(toFtsQuery("What is the retention policy?")).toBe('"retention" OR "policy"');
  });

  it("returns null for punctuation-only queries", () => {
    expect(toFtsQuery("*** () ---")).toBeNull();
  });
});

describe("ValidatedSourceRegistry", () => {
  it("ingests text with SHA-256 provenance and retrieves matching passages", () => {
    const { source, chunkCount } = registry.ingestText({
      id: "SRC-001",
      title: "SMF Retention Standard",
      text: SAMPLE,
      uri: "file:///corpus/retention.md",
      version: "2.1",
      approvedBy: "legal",
      approvedAt: "2026-03-01T00:00:00.000Z",
    });

    expect(source.sha256).toBe(sha256Hex(SAMPLE));
    expect(chunkCount).toBeGreaterThanOrEqual(2);
    expect(source.version).toBe("2.1");

    const hits = registry.search("How long are records kept?");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].sourceId).toBe("SRC-001");
    expect(hits[0].title).toBe("SMF Retention Standard");
    expect(hits[0].text).toContain("seven years");
    expect(hits[0].sourceSha256).toBe(source.sha256);
    expect(hits[0].score).toBeGreaterThan(0);
  });

  it("returns no passages for an out-of-corpus question", () => {
    registry.ingestText({
      id: "SRC-001",
      title: "Retention",
      text: SAMPLE,
      uri: "file:///r.md",
      approvedBy: "legal",
    });
    expect(registry.search("quantum chromodynamics lattice")).toEqual([]);
  });

  it("survives hostile FTS syntax in queries", () => {
    registry.ingestText({
      id: "SRC-001",
      title: "Retention",
      text: SAMPLE,
      uri: "file:///r.md",
      approvedBy: "legal",
    });
    expect(() => registry.search('retention" OR 1=1; DROP TABLE sources; --')).not.toThrow();
    expect(registry.search('retention" OR 1=1; DROP TABLE sources; --').length).toBeGreaterThan(0);
    expect(registry.listSources()).toHaveLength(1);
  });

  it("re-ingesting an id replaces its old chunks and FTS rows", () => {
    registry.ingestText({
      id: "SRC-001",
      title: "v1",
      text: "Alpha procedure for onboarding.",
      uri: "file:///a.md",
      approvedBy: "ops",
    });
    expect(registry.search("alpha onboarding").length).toBe(1);

    registry.ingestText({
      id: "SRC-001",
      title: "v2",
      text: "Beta procedure for offboarding.",
      uri: "file:///a.md",
      approvedBy: "ops",
    });

    expect(registry.search("alpha")).toEqual([]);
    expect(registry.search("beta offboarding").length).toBe(1);
  });

  it("ingests a file and hashes the original bytes", () => {
    const filePath = path.join(dir, "policy.json");
    const raw = JSON.stringify({ rule: "Least privilege is mandatory for privileged accounts." });
    fs.writeFileSync(filePath, raw);

    const { source, chunkCount } = registry.ingestFile({
      id: "SRC-002",
      title: "Privilege Policy",
      filePath,
      approvedBy: "ciso",
    });

    expect(source.sha256).toBe(sha256Hex(raw));
    expect(source.uri).toBe(`file://${filePath}`);
    expect(chunkCount).toBeGreaterThan(0);
    expect(registry.search("privileged accounts").length).toBeGreaterThan(0);
  });

  it("rejects malformed source ids", () => {
    expect(() =>
      registry.ingestText({
        id: "BAD-1",
        title: "x",
        text: "x",
        uri: "file:///x",
        approvedBy: "ops",
      })
    ).toThrow(/SRC-#/);
  });

  it("removes sources and their searchable chunks", () => {
    registry.ingestText({
      id: "SRC-003",
      title: "Temp",
      text: "Ephemeral guidance about archives.",
      uri: "file:///t.md",
      approvedBy: "ops",
    });
    expect(registry.search("ephemeral archives").length).toBe(1);
    expect(registry.removeSource("SRC-003")).toBe(true);
    expect(registry.search("ephemeral archives")).toEqual([]);
    expect(registry.listSources()).toEqual([]);
  });

  it("detects chunk tampering through verifyIntegrity", () => {
    registry.ingestText({
      id: "SRC-004",
      title: "Integrity",
      text: SAMPLE,
      uri: "file:///i.md",
      approvedBy: "ops",
    });
    expect(registry.verifyIntegrity("SRC-004")).toMatchObject({
      ok: true,
      badChunkIds: [],
    });

    const dbFile = path.join(dir, "sources.db");
    const raw = new Database(dbFile);
    raw.prepare("UPDATE source_chunks SET text = 'tampered' WHERE source_id = 'SRC-004'").run();
    raw.close();

    const check = registry.verifyIntegrity("SRC-004");
    expect(check.ok).toBe(false);
    expect(check.badChunkIds.length).toBeGreaterThan(0);
    expect(crypto.createHash("sha256").update("x").digest("hex")).toHaveLength(64);
  });

  it("detects source-level SHA-256 tampering through verifyIntegrity", () => {
    registry.ingestText({
      id: "SRC-005",
      title: "Source hash",
      text: SAMPLE,
      uri: "file:///s.md",
      approvedBy: "ops",
    });
    expect(registry.verifyIntegrity("SRC-005")).toMatchObject({
      ok: true,
      badSourceIds: [],
    });

    const dbFile = path.join(dir, "sources.db");
    const raw = new Database(dbFile);
    raw.prepare("UPDATE sources SET sha256 = ? WHERE id = 'SRC-005'").run("0".repeat(64));
    raw.close();

    const check = registry.verifyIntegrity("SRC-005");
    expect(check.ok).toBe(false);
    expect(check.badSourceIds).toContain("SRC-005");
  });
});
