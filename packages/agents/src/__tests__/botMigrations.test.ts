import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { AgentProfileStore } from "../store.js";

it("backfills pre-extension profiles once without rewriting agent data", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "bot-migration-"));
  let store = new AgentProfileStore({ workspaceRoot });
  try {
    const legacy = store.create({
      id: "writer",
      name: "Writing Coach",
      description: "Review drafts",
      systemPrompt: "Suggest edits.",
      skills: ["editing"],
      enabled: false,
    });
    store.ensureSystemProfile("primary", workspaceRoot);
    store.close();
    const db = new Database(store.dbPath);
    db.exec(
      "DROP TABLE bot_operations; DROP TABLE bot_metadata; DROP TABLE bot_migrations;",
    );
    db.close();
    store = new AgentProfileStore({ workspaceRoot });
    const migrated = store.bots.list();
    expect(store.bots.get("writer")).toMatchObject({
      agent: legacy,
      metadata: { status: "paused", revision: 1 },
    });
    expect(store.bots.get("primary").metadata.status).toBe("active");
    store.close();
    store = new AgentProfileStore({ workspaceRoot });
    expect(store.bots.list()).toEqual(migrated);
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
