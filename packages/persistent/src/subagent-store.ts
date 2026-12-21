import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  SUBAGENT_ID_PATTERN,
  isSubagentRunState,
  type SubagentRunRecord,
} from "./subagent-types.js";

export function newSubagentId(): string {
  return `sa_${crypto.randomBytes(6).toString("hex")}`;
}

export function safeSubagentId(id: string): string {
  if (typeof id !== "string" || !SUBAGENT_ID_PATTERN.test(id)) {
    throw new Error("Invalid subagent id");
  }
  return id;
}

function isRecordShape(value: unknown): value is SubagentRunRecord {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<SubagentRunRecord>;
  return (
    row.version === 1 &&
    typeof row.id === "string" &&
    typeof row.parentSessionId === "string" &&
    isSubagentRunState(row.state)
  );
}

export class SubagentRunStore {
  private readonly rootDir: string;

  constructor(workspaceRoot: string) {
    this.rootDir = path.resolve(workspaceRoot, "subagents");
  }

  get directory(): string {
    return this.rootDir;
  }

  private filePath(id: string): string {
    const safeId = safeSubagentId(id);
    const filePath = path.resolve(this.rootDir, `${safeId}.json`);
    const relative = path.relative(this.rootDir, filePath);
    if (
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      relative.includes(path.sep)
    ) {
      throw new Error("Invalid subagent id");
    }
    return filePath;
  }

  private ensureDir(): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  private atomicWrite(filePath: string, record: SubagentRunRecord): void {
    this.ensureDir();
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  load(id: string): SubagentRunRecord | null {
    if (typeof id !== "string" || !SUBAGENT_ID_PATTERN.test(id)) return null;
    const filePath = this.filePath(id);
    if (!fs.existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      return isRecordShape(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  save(record: SubagentRunRecord): void {
    this.atomicWrite(this.filePath(record.id), record);
  }

  listAll(): SubagentRunRecord[] {
    if (!fs.existsSync(this.rootDir)) return [];
    const records: SubagentRunRecord[] = [];
    for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -".json".length);
      try {
        const record = this.load(id);
        if (record) records.push(record);
      } catch {
        // Skip unreadable names; boot recovery stays non-fatal.
      }
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  listActive(): SubagentRunRecord[] {
    return this.listAll().filter(
      (record) => record.state === "queued" || record.state === "running"
    );
  }
}
