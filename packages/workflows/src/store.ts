import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { WorkflowRunRecord } from "./types.js";

interface RunRow {
  run_id: string;
  record_json: string;
}

export class WorkflowStore {
  private readonly db: Database.Database;

  constructor(workspaceRoot: string, dbPath?: string) {
    const dir = path.join(path.resolve(workspaceRoot), "workflows");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const resolved = dbPath ?? path.join(dir, "runs.sqlite");
    this.db = new Database(resolved);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_runs (
        run_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.recoverInterrupted();
  }

  private recoverInterrupted(): void {
    const rows = this.db
      .prepare("SELECT run_id, record_json FROM workflow_runs")
      .all() as RunRow[];
    const update = this.db.prepare(
      "UPDATE workflow_runs SET record_json = ?, updated_at = ? WHERE run_id = ?"
    );
    const now = new Date().toISOString();
    for (const row of rows) {
      const record = JSON.parse(row.record_json) as WorkflowRunRecord;
      if (record.state === "running" || record.state === "pending") {
        record.state = "failed";
        record.error = "Workflow run interrupted by process restart.";
        record.finishedAt = now;
        update.run(JSON.stringify(record), now, record.runId);
      }
    }
  }

  save(record: WorkflowRunRecord): void {
    if (record.botId && !record.bindingRevision)
      throw new Error("Missing workflow binding");
    this.db
      .prepare(
        `INSERT INTO workflow_runs (run_id, record_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`
      )
      .run(record.runId, JSON.stringify(record), new Date().toISOString());
  }

  get(runId: string): WorkflowRunRecord | undefined {
    const row = this.db
      .prepare("SELECT run_id, record_json FROM workflow_runs WHERE run_id = ?")
      .get(runId) as RunRow | undefined;
    if (!row) return undefined;
    return JSON.parse(row.record_json) as WorkflowRunRecord;
  }

  list(limit = 50): WorkflowRunRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        "SELECT run_id, record_json FROM workflow_runs ORDER BY updated_at DESC LIMIT ?"
      )
      .all(safeLimit) as RunRow[];
    return rows.map((row) => JSON.parse(row.record_json) as WorkflowRunRecord);
  }

  close(): void {
    this.db.close();
  }
}
