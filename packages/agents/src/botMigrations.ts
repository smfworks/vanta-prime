import type Database from "better-sqlite3";
import { BotMetadataSchema, type BotMetadata } from "./botSchema.js";
import type { AgentProfile } from "./schema.js";

export function saveMetadata(
  db: Database.Database,
  input: BotMetadata,
): BotMetadata {
  const data = BotMetadataSchema.parse(input);
  db.prepare(
    `INSERT INTO bot_metadata(bot_id, slug, data) VALUES (?, ?, ?)
    ON CONFLICT(bot_id) DO UPDATE SET slug=excluded.slug, data=excluded.data`,
  ).run(data.botId, data.identity.slug, JSON.stringify(data));
  return data;
}

export function seedMetadata(
  db: Database.Database,
  agent: AgentProfile,
): BotMetadata {
  const palette = ["#2563eb", "#0f766e", "#9333ea", "#be123c"];
  let slug = agent.id;
  for (
    let n = 1;
    db.prepare("SELECT 1 FROM bot_metadata WHERE slug=?").get(slug);
    n++
  ) {
    const suffix = "-" + n;
    slug = agent.id.slice(0, 64 - suffix.length) + suffix;
  }
  return saveMetadata(db, {
    botId: agent.id,
    revision: 1,
    status: agent.enabled ? "active" : "paused",
    identity: {
      slug,
      role: "",
      tagline: "",
      tags: [],
      avatar: { kind: "glyph", glyph: agent.id[0].toUpperCase() },
      accentColor:
        palette[
          [...agent.id].reduce((sum, c) => sum + c.charCodeAt(0), 0) %
            palette.length
        ],
    },
    persona: { guardrails: [], starterPrompts: [] },
    modelSettings: { fallbacks: [] },
  });
}

export function migrateBots(
  db: Database.Database,
  list: () => AgentProfile[],
): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bot_migrations(version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS bot_metadata(
        bot_id TEXT PRIMARY KEY REFERENCES agent_profiles(id) ON DELETE CASCADE,
        slug TEXT UNIQUE NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_operations(
        operation_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, bot_id TEXT REFERENCES agent_profiles(id) ON DELETE SET NULL
      );
    `);
    if (db.prepare("SELECT 1 FROM bot_migrations WHERE version=1").get())
      return;
    for (const profile of list()) seedMetadata(db, profile);
    db.prepare("INSERT INTO bot_migrations VALUES (1)").run();
  }).immediate();
}
