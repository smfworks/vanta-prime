import fs from "node:fs";
import path from "node:path";
import { isTerminalState } from "./state-machine.js";
import {
  emptyLedger,
  emptyUsage,
  type PersistentRun,
  type PersistentRunState,
} from "./types.js";

const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function safeSessionId(sessionId: string): string {
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw new Error("Invalid session id");
  }
  if (sessionId.includes("..") || sessionId.includes("/") || sessionId.includes("\\")) {
    throw new Error("Invalid session id");
  }
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error("Invalid session id");
  }
  return sessionId;
}

function isRunShape(value: unknown): value is PersistentRun {
  if (!value || typeof value !== "object") return false;
  const run = value as Partial<PersistentRun>;
  return (
    run.version === 1 &&
    typeof run.runId === "string" &&
    typeof run.sessionId === "string" &&
    typeof run.state === "string"
  );
}

function failedCorruptRun(sessionId: string, message: string): PersistentRun {
  const now = new Date().toISOString();
  return {
    version: 1,
    runId: "pr_000000000000",
    sessionId,
    agentId: "persistent",
    origin: "operator_console",
    state: "failed",
    failureMessage: message,
    profile: "local",
    budget: {
      maxRounds: 12,
      maxWallClockMs: 30 * 60_000,
      maxTotalTokens: 400_000,
      maxConsecutiveErrors: 3,
      maxGateFailures: 3,
      stuckRounds: 3,
    },
    usage: { ...emptyUsage(now), activeSince: null },
    contract: {
      outcome: "",
      verification: "",
      constraints: "",
      boundaries: "",
      stopWhen: "",
    },
    gates: [],
    allowUnverifiedCompletion: false,
    gateResults: [],
    fingerprints: [],
    ledger: emptyLedger(),
    waitingUntil: null,
    waitReason: null,
    concurrencySlots: 1,
    specialistCount: 0,
    recentSpecialists: [],
    compactionCount: 0,
    compactionThresholdChars: 12_000,
    checkpoints: [],
    createdAt: now,
    updatedAt: now,
  };
}

export class PersistentRunStore {
  private readonly rootDir: string;
  private readonly archiveDir: string;

  constructor(workspaceRoot: string) {
    this.rootDir = path.resolve(workspaceRoot, "persistent");
    this.archiveDir = path.join(this.rootDir, "archive");
  }

  private filePath(sessionId: string): string {
    const safeId = safeSessionId(sessionId);
    const filePath = path.resolve(this.rootDir, `${safeId}.json`);
    const relative = path.relative(this.rootDir, filePath);
    if (
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      relative.includes(path.sep)
    ) {
      throw new Error("Invalid session id");
    }
    return filePath;
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    fs.mkdirSync(this.archiveDir, { recursive: true });
  }

  private atomicWrite(filePath: string, run: PersistentRun): void {
    this.ensureDirs();
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(run, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  private readFile(filePath: string, sessionId: string): PersistentRun | null {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!isRunShape(parsed)) {
        const failed = failedCorruptRun(sessionId, "Corrupt persistent run record");
        this.atomicWrite(filePath, failed);
        return failed;
      }
      return parsed;
    } catch {
      const failed = failedCorruptRun(sessionId, "Corrupt persistent run JSON");
      try {
        this.atomicWrite(filePath, failed);
      } catch {
        // Boot must continue even if the rewrite fails.
      }
      return failed;
    }
  }

  load(sessionId: string): PersistentRun | null {
    return this.readFile(this.filePath(sessionId), safeSessionId(sessionId));
  }

  save(run: PersistentRun): void {
    const filePath = this.filePath(run.sessionId);
    const existing = this.readFile(filePath, run.sessionId);
    if (
      existing &&
      existing.runId !== run.runId &&
      isTerminalState(existing.state)
    ) {
      this.archive(existing);
    }
    this.atomicWrite(filePath, run);
  }

  archive(run: PersistentRun): void {
    this.ensureDirs();
    const stamp = run.updatedAt.replace(/[:.]/g, "-");
    const archivePath = path.join(
      this.archiveDir,
      `${safeSessionId(run.sessionId)}-${run.runId}-${stamp}.json`
    );
    this.atomicWrite(archivePath, run);
  }

  listAll(): PersistentRun[] {
    this.ensureDirs();
    const runs: PersistentRun[] = [];
    for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const sessionId = entry.name.slice(0, -".json".length);
      try {
        const run = this.readFile(path.join(this.rootDir, entry.name), sessionId);
        if (run) runs.push(run);
      } catch {
        // Skip unreadable names; boot recovery stays non-fatal.
      }
    }
    return runs;
  }

  listNonTerminal(): PersistentRun[] {
    return this.listAll().filter((run) => !isTerminalState(run.state));
  }

  listByState(state: PersistentRunState): PersistentRun[] {
    return this.listAll().filter((run) => run.state === state);
  }
}
