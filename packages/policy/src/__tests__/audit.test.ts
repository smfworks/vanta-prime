import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  AuditQueryError,
  type AuditEventInput,
  type AuditEventRow,
  type AuditOutcome,
} from "../audit.js";

let dir: string;
let dbPath: string;
let audit: AuditLog;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-audit-"));
  dbPath = path.join(dir, "audit.db");
  audit = new AuditLog(dbPath);
});

afterEach(() => {
  audit.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function append(input: Partial<AuditEventInput> = {}): AuditEventRow {
  return audit.append({
    sessionId: "s1",
    agentId: "operator",
    toolName: "fs_read",
    hookId: "capability",
    outcome: "allow",
    ...input,
  });
}

const ids = (events: AuditEventRow[]): number[] => events.map((event) => event.id);

describe("AuditLog.query", () => {
  it("matches tail when no filter is set", () => {
    for (let i = 0; i < 60; i += 1) append();
    const result = audit.query();
    expect(result.events).toEqual(audit.tail(50));
    expect(result).toMatchObject({ total: 60, hasMore: true, nextCursor: 11 });
    expect(audit.query({ limit: 60 })).toMatchObject({ hasMore: false, nextCursor: null });
    expect(audit.query({ limit: 0 }).events).toHaveLength(1);
    expect(audit.query({ limit: 10_000 }).events).toHaveLength(60);
  });

  it("applies each filter", () => {
    append({ toolName: "fs_read", outcome: "allow" });
    append({ toolName: "fs_write", outcome: "block", code: "DENIED", sessionId: "s2" });
    append({ toolName: "shell_exec", outcome: "require_approval", agentId: "helper" });
    append({ toolName: "FS_READ", outcome: "modify", reason: "Trimmed 100% of a_b" });

    expect(ids(audit.query({ outcome: "block" }).events)).toEqual([2]);
    expect(ids(audit.query({ outcome: ["allow", "modify"] }).events)).toEqual([4, 1]);
    expect(ids(audit.query({ outcome: [] }).events)).toEqual([4, 3, 2, 1]);
    expect(ids(audit.query({ toolName: "fs_read" }).events)).toEqual([4, 1]);
    expect(ids(audit.query({ toolName: "FS_" }).events)).toEqual([4, 2, 1]);
    expect(ids(audit.query({ sessionId: "s2" }).events)).toEqual([2]);
    expect(audit.query({ sessionId: "s" }).total).toBe(0);
    expect(ids(audit.query({ agentId: "helper" }).events)).toEqual([3]);
    for (const [search, expected] of [
      ["SHELL", [3]],
      ["trimmed", [4]],
      ["denied", [2]],
      ["S2", [2]],
      ["HELP", [3]],
      ["capab", [4, 3, 2, 1]],
      // Wildcards of LIKE are ordinary characters here.
      ["100%", [4]],
      ["f%d", []],
      ["fs_", [4, 2, 1]],
      ["' OR 1=1 --", []],
    ] as const) {
      expect(ids(audit.query({ search }).events), search).toEqual(expected);
    }
  });

  it("compares times across formats, with inclusive bounds", () => {
    for (let i = 0; i < 3; i += 1) append();
    const db = new Database(dbPath);
    for (const hour of [1, 2, 3]) {
      db.prepare("UPDATE audit_events SET timestamp = ? WHERE id = ?").run(
        `2026-01-01T0${hour}:00:00.000Z`,
        hour
      );
    }
    db.close();
    expect(ids(audit.query({ since: "2026-01-01T02:00:00Z" }).events)).toEqual([3, 2]);
    expect(ids(audit.query({ until: "2026-01-01T03:00:00+01:00" }).events)).toEqual([2, 1]);
    expect(
      ids(audit.query({ since: "2026-01-01T01:30:00Z", until: "2026-01-01T02:30:00Z" }).events)
    ).toEqual([2]);
  });

  it("combines filters and counts matches beyond the page", () => {
    for (let i = 0; i < 12; i += 1) {
      append({
        toolName: i % 2 ? "fs_write" : "fs_read",
        outcome: i % 3 ? "allow" : "block",
        sessionId: i < 6 ? "early" : "late",
      });
    }
    const result = audit.query({
      toolName: "fs_",
      outcome: "allow",
      sessionId: "late",
      search: "WRITE",
      limit: 1,
    });
    expect(ids(result.events)).toEqual([12]);
    expect(result).toMatchObject({ total: 2, hasMore: true, nextCursor: 12 });
  });

  it("pages without gaps or duplicates while events are appended", () => {
    for (let i = 0; i < 25; i += 1) append({ outcome: i % 2 ? "block" : "allow" });
    const expected = ids(audit.query({ outcome: "block", limit: 500 }).events);
    const seen: number[] = [];
    let cursor: number | undefined;
    for (;;) {
      const page = audit.query({ outcome: "block", limit: 5, cursor });
      seen.push(...ids(page.events));
      append({ outcome: "block" });
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(expected);
  });

  it("rejects filters it cannot apply", () => {
    append();
    for (const bad of [
      { outcome: "allowed" as AuditOutcome },
      { since: "yesterday-ish" },
      { until: "nope" },
      { cursor: 0 },
      { cursor: 1.5 },
      { cursor: "3" as unknown as number },
    ]) {
      expect(() => audit.query(bad), JSON.stringify(bad)).toThrow(AuditQueryError);
    }
  });
});

describe("AuditLog.onAppend", () => {
  it("reports each committed event and stops after unsubscribing", () => {
    const seen: AuditEventRow[] = [];
    const stop = audit.onAppend((event) => {
      expect(audit.tail(1)[0]?.id).toBe(event.id);
      expect(audit.verifyChain().ok).toBe(true);
      seen.push(event);
    });
    const first = append({ reason: "one" });
    append({ reason: "two" });
    stop();
    append();
    expect(seen.map((event) => event.reason)).toEqual(["one", "two"]);
    expect(seen[0]).toEqual(first);
  });

  it("keeps recording when a listener throws or edits its copy", () => {
    audit.onAppend((event) => {
      event.reason = "edited";
      throw new Error("observer failed");
    });
    expect(append({ reason: "kept" }).reason).toBe("kept");
    expect(audit.tail(1)[0]?.reason).toBe("kept");
    expect(audit.verifyChain()).toEqual({ ok: true, count: 1 });
  });
});
