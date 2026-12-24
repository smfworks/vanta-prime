import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
export interface BotSessionRecord {
  parentSessionId?: string;
  botId: string;
  sessionId: string;
  title: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}
export class SessionOwnership {
  constructor(
    private db: Database.Database,
    readonly botId: string
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS bot_sessions(id TEXT PRIMARY KEY,owner TEXT,record TEXT);CREATE TABLE IF NOT EXISTS bot_assets(id TEXT PRIMARY KEY,owner TEXT,session TEXT,kind TEXT,content TEXT)"
    );
  }
  create(title = "", parentSessionId?: string) {
    const now = new Date().toISOString();
    if (parentSessionId) this.require(parentSessionId);
    const row = {
      parentSessionId,
      botId: this.botId,
      sessionId: randomUUID(),
      title,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare("INSERT INTO bot_sessions VALUES(?,?,?)")
      .run(row.sessionId, this.botId, JSON.stringify(row));
    return row;
  }
  list(): BotSessionRecord[] {
    return (
      this.db
        .prepare("SELECT record FROM bot_sessions WHERE owner=?")
        .all(this.botId) as { record: string }[]
    ).map((row) => JSON.parse(row.record));
  }
  require(id: string) {
    const row = this.db
      .prepare("SELECT record FROM bot_sessions WHERE owner=? AND id=?")
      .get(this.botId, id) as { record: string } | undefined;
    if (!row) throw new Error("Session scope mismatch");
    return JSON.parse(row.record) as BotSessionRecord;
  }
  update(id: string, title: string, pinned: boolean) {
    const row = {
      ...this.require(id),
      title,
      pinned,
      updatedAt: new Date().toISOString(),
    };
    this.db
      .prepare("UPDATE bot_sessions SET record=? WHERE id=? AND owner=?")
      .run(JSON.stringify(row), id, this.botId);
    return row;
  }
  attach(session: string, kind: "attachment" | "artifact", content: string) {
    this.require(session);
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO bot_assets VALUES(?,?,?,?,?)")
      .run(id, this.botId, session, kind, content);
    return { assetId: id, kind, sessionId: session, botId: this.botId };
  }
  asset(id: string, remove = false) {
    const row = this.db
      .prepare(
        "SELECT id as assetId,session as sessionId,kind,content FROM bot_assets WHERE owner=? AND id=?"
      )
      .get(this.botId, id) as { sessionId: string; content: string } | undefined;
    if (!row) throw new Error("Asset scope mismatch");
    if (!remove) return row;
    this.db.prepare("DELETE FROM bot_assets WHERE owner=? AND id=?").run(this.botId, id);
    return { ...row, content: "", removed: true };
  }
}
