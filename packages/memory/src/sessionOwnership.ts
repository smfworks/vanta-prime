import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
export interface BotSessionRecord {
  archived?: boolean;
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
    db.exec("CREATE TABLE IF NOT EXISTS bot_uploads(id TEXT PRIMARY KEY, expires INTEGER)");
    db.exec(
      "CREATE TABLE IF NOT EXISTS bot_outputs(owner TEXT,session TEXT,run TEXT,asset TEXT,usage TEXT,PRIMARY KEY(owner,session,run))"
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS bot_sessions(id TEXT PRIMARY KEY,owner TEXT,record TEXT);CREATE TABLE IF NOT EXISTS bot_assets(id TEXT PRIMARY KEY,owner TEXT,session TEXT,kind TEXT,content TEXT)"
    );
  }
  output(
    session: string,
    run: string,
    content: string,
    usage?: { promptTokens: number; estimated?: boolean }
  ) {
    return this.db.transaction(() => {
      const artifact = this.attach(session, "artifact", content);
      this.db
        .prepare("INSERT INTO bot_outputs VALUES(?,?,?,?,?)")
        .run(this.botId, session, run, artifact.assetId, JSON.stringify(usage ?? null));
      return artifact;
    })();
  }
  outputs(session: string) {
    this.require(session);
    const rows = this.db
      .prepare("SELECT run, asset, usage FROM bot_outputs WHERE owner=? AND session=?")
      .all(this.botId, session) as { run: string; asset: string; usage: string }[];
    return new Map(
      rows.map((row) => [row.run, { artifactId: row.asset, usage: JSON.parse(row.usage) }])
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
      this.db.prepare("SELECT record FROM bot_sessions WHERE owner=?").all(this.botId) as {
        record: string;
      }[]
    ).map((row) => JSON.parse(row.record));
  }
  require(id: string) {
    const row = this.db
      .prepare("SELECT record FROM bot_sessions WHERE owner=? AND id=?")
      .get(this.botId, id) as { record: string } | undefined;
    if (!row) throw new Error("Session scope mismatch");
    return JSON.parse(row.record) as BotSessionRecord;
  }
  update(id: string, title: string, pinned: boolean, archived = this.require(id).archived) {
    const row = {
      ...this.require(id),
      title,
      pinned,
      archived,
      updatedAt: new Date().toISOString(),
    };
    this.db
      .prepare("UPDATE bot_sessions SET record=? WHERE id=? AND owner=?")
      .run(JSON.stringify(row), id, this.botId);
    return row;
  }
  private expireUploads() {
    const now = Date.now();
    this.db
      .prepare(
        "DELETE FROM bot_assets WHERE kind='attachment' AND id IN (SELECT id FROM bot_uploads WHERE expires <= ?)"
      )
      .run(now);
    this.db.prepare("DELETE FROM bot_uploads WHERE expires <= ?").run(now);
  }
  attach(session: string, kind: "attachment" | "artifact", content: string) {
    this.require(session);
    this.expireUploads();
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO bot_assets VALUES(?,?,?,?,?)")
      .run(id, this.botId, session, kind, content);
    if (kind === "attachment")
      this.db.prepare("INSERT INTO bot_uploads VALUES(?,?)").run(id, Date.now() + 7 * 86400000);
    return { assetId: id, kind, sessionId: session, botId: this.botId };
  }
  asset(id: string, remove = false) {
    this.expireUploads();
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
