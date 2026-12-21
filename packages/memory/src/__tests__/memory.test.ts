import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import { MemoryStore } from "../index.js";

let dir: string;
let store: MemoryStore;

function makeStore(patch?: Parameters<typeof applySettingsPatch>[1]) {
  let settings = loadDefaultSettings(dir);
  if (patch) settings = applySettingsPatch(settings, patch, dir);
  const policy = new PolicyEngine(settings);
  return new MemoryStore(dir, policy);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-memory-"));
  store = makeStore();
});

afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("transcript storage and FTS5 search", () => {
  it("appends JSONL transcripts and makes them searchable", async () => {
    await store.appendTurn({
      sessionId: "sess-1",
      agentId: "primary",
      role: "user",
      content: "Document the retention schedule for archive data.",
      timestamp: "2026-12-18T10:00:00.000Z",
    });
    await store.appendTurn({
      sessionId: "sess-1",
      agentId: "primary",
      role: "assistant",
      content: "Records are retained for seven years.",
      timestamp: "2026-12-18T10:00:05.000Z",
    });

    const jsonl = path.join(dir, "sessions", "sess-1.jsonl");
    expect(fs.readFileSync(jsonl, "utf8").trim().split("\n")).toHaveLength(2);

    const hits = store.searchSessions("retention schedule");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].sessionId).toBe("sess-1");
    expect(hits[0].snippet).toContain("retention");

    expect(store.searchSessions("quantum chromodynamics")).toEqual([]);
  });

  it("survives hostile FTS query syntax", async () => {
    await store.appendTurn({
      sessionId: "sess-2",
      agentId: "primary",
      role: "user",
      content: "Deployment checklist for the gateway daemon.",
      timestamp: "2026-12-18T10:01:00.000Z",
    });
    expect(() => store.searchSessions('checklist" OR 1=1; DROP TABLE session_turns; --')).not.toThrow();
    expect(store.searchSessions('checklist" OR 1=1; DROP TABLE session_turns; --').length).toBeGreaterThan(0);
  });

  it("sanitizes session ids used as filenames", async () => {
    await store.appendTurn({
      sessionId: "../escape/../../sess",
      agentId: "primary",
      role: "user",
      content: "Safe path test.",
      timestamp: "2026-12-18T10:02:00.000Z",
    });
    const files = fs.readdirSync(path.join(dir, "sessions"));
    expect(files).toHaveLength(1);
    expect(files[0]).not.toContain("/");
    expect(files[0].endsWith(".jsonl")).toBe(true);
  });

  it("returns no results for empty or punctuation-only queries", () => {
    expect(store.searchSessions("")).toEqual([]);
    expect(store.searchSessions("*** ---")).toEqual([]);
  });
});

describe("durable notes", () => {
  it("blocks note writes while memory.autoPersist is OFF", async () => {
    const result = await store.writeMemoryNote({
      agentId: "primary",
      sessionId: "s1",
      target: "curated",
      heading: "Convention",
      content: "Release notes are drafted on Fridays.",
      regulatoryMode: false,
    });
    expect(result.written).toBe(false);
    expect(result.blockedReason).toContain("memory.autoPersist");
    expect(await store.readMemory()).toBe("");
  });

  it("writes curated memory and dated notes when allowed", async () => {
    const allowed = makeStore({
      capabilities: { "memory.autoPersist": { enabled: true, approval: "allow" } },
    });
    try {
      const curated = await allowed.writeMemoryNote({
        agentId: "primary",
        sessionId: "s1",
        target: "curated",
        heading: "Preference",
        content: "Michael prefers short status notes.",
        regulatoryMode: false,
      });
      expect(curated.written).toBe(true);
      expect(curated.path).toBe("MEMORY.md");
      expect(await allowed.readMemory()).toContain("Michael prefers short status notes.");

      const daily = await allowed.writeMemoryNote({
        agentId: "primary",
        sessionId: "s1",
        target: "daily",
        heading: "Log",
        content: "Shipped phase 3.",
        regulatoryMode: false,
      });
      expect(daily.written).toBe(true);
      expect(daily.path).toBe(path.join("notes", `${new Date().toISOString().slice(0, 10)}.md`));
      const notes = await allowed.readDatedNotes(new Date().toISOString().slice(0, 10));
      expect(notes).toContain("Shipped phase 3.");
    } finally {
      allowed.close();
    }
  });

  it("reports pending approval when memory.autoPersist defaults to ask", async () => {
    const ask = makeStore({
      capabilities: { "memory.autoPersist": { enabled: true, approval: "ask" } },
    });
    try {
      const result = await ask.writeMemoryNote({
        agentId: "primary",
        sessionId: "s1",
        target: "curated",
        heading: "H",
        content: "C",
        regulatoryMode: false,
      });
      expect(result.written).toBe(false);
      expect(result.blockedReason).toContain("Approve");
    } finally {
      ask.close();
    }
  });

  it("refuses to follow a symlinked MEMORY.md or notes directory with skipPolicy", async () => {
    const outsideFile = path.join(dir, "outside-memory.md");
    fs.writeFileSync(outsideFile, "outside content", "utf8");
    fs.symlinkSync(outsideFile, path.join(dir, "MEMORY.md"));

    const fileResult = await store.writeMemoryNote({
      agentId: "primary",
      sessionId: "s1",
      target: "curated",
      heading: "Escaped",
      content: "Should not write outside.",
      regulatoryMode: false,
      skipPolicy: true,
    });
    expect(fileResult.written).toBe(false);
    expect(fileResult.blockedReason).toMatch(/symlink/i);
    expect(fs.readFileSync(outsideFile, "utf8")).toBe("outside content");

    const outsideNotes = path.join(dir, "outside-notes");
    fs.mkdirSync(outsideNotes);
    fs.symlinkSync(outsideNotes, path.join(dir, "notes"));
    const dailyResult = await store.writeMemoryNote({
      agentId: "primary",
      sessionId: "s1",
      target: "daily",
      heading: "Escaped",
      content: "Should not write outside.",
      regulatoryMode: false,
      skipPolicy: true,
    });
    expect(dailyResult.written).toBe(false);
    expect(dailyResult.blockedReason).toMatch(/symlink/i);
    expect(fs.readdirSync(outsideNotes)).toEqual([]);
  });
});
