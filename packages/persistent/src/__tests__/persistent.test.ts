import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256Canonical as verifySha256Canonical } from "@vanta-prime/verify";
import {
  BUDGET_PROFILES,
  PersistentRunStore,
  SlotQueue,
  TERMINAL_STATES,
  checkBudgets,
  checkDuplicate,
  clampWaitDuration,
  compactHistory,
  detectStuck,
  emptyLedger,
  emptyUsage,
  fingerprintRound,
  intersectReadOnlyTools,
  recordSideEffect,
  recordSuppression,
  remainingWallClockMs,
  resolveBudget,
  resolveConcurrencySlots,
  sha256Canonical,
  shouldCompactHistory,
  sideEffectKey,
  startInterruptibleWait,
  transition,
  applyTaskLedgerUpdate,
  emptyTaskLedger,
  type PersistentRun,
  type TaskLedger,
} from "../index.js";

function baseRun(overrides: Partial<PersistentRun> = {}): PersistentRun {
  const now = "2026-12-21T12:00:00.000Z";
  return {
    version: 1,
    runId: "pr_abcdef123456",
    sessionId: "sess-1",
    agentId: "operator",
    origin: "operator_console",
    state: "active",
    profile: "local",
    budget: resolveBudget("local"),
    usage: emptyUsage(now),
    contract: {
      outcome: "Write a note",
      verification: "note exists",
      constraints: "workspace only",
      boundaries: "no network",
      stopWhen: "note written",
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
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("state machine", () => {
  it("lists terminal states and refuses transitions out of them", () => {
    expect([...TERMINAL_STATES].sort()).toEqual(
      ["budget_exceeded", "completed", "failed", "stopped"].sort()
    );
    const completed = transition(baseRun(), {
      type: "complete",
      at: "2026-12-21T12:01:00.000Z",
    });
    expect(completed.state).toBe("completed");
    expect(() =>
      transition(completed, { type: "resume", at: "2026-12-21T12:02:00.000Z" })
    ).toThrow(/cannot accept/);
  });

  it("pauses from active and resumes only from paused or blocked", () => {
    const paused = transition(baseRun(), {
      type: "pause",
      reason: "operator_paused",
      at: "2026-12-21T12:00:10.000Z",
    });
    expect(paused.state).toBe("paused");
    expect(paused.pauseReason).toBe("operator_paused");
    expect(paused.usage.activeSince).toBeNull();
    expect(paused.usage.activeMs).toBe(10_000);

    const resumed = transition(paused, {
      type: "resume",
      at: "2026-12-21T12:05:00.000Z",
    });
    expect(resumed.state).toBe("active");
    expect(resumed.pauseReason).toBeUndefined();
    expect(resumed.usage.activeSince).toBe("2026-12-21T12:05:00.000Z");

    expect(() =>
      transition(baseRun(), { type: "resume", at: "2026-12-21T12:01:00.000Z" })
    ).toThrow(/paused or blocked/);
  });

  it("resets the fingerprint window when resuming from blocked", () => {
    const blocked = transition(
      baseRun({
        fingerprints: [
          {
            round: 1,
            toolCallsHash: "a",
            outputHash: "b",
            ledgerSize: 0,
            gatePassCount: 0,
          },
        ],
      }),
      {
        type: "block",
        reason: "stuck_no_progress",
        at: "2026-12-21T12:00:05.000Z",
      }
    );
    expect(blocked.state).toBe("blocked");
    const resumed = transition(blocked, {
      type: "resume",
      at: "2026-12-21T12:00:06.000Z",
    });
    expect(resumed.state).toBe("active");
    expect(resumed.fingerprints).toEqual([]);
  });
});

describe("budgets", () => {
  it("exposes local and frontier profiles", () => {
    expect(BUDGET_PROFILES.local).toEqual({
      maxRounds: 12,
      maxWallClockMs: 30 * 60_000,
      maxTotalTokens: 400_000,
      maxConsecutiveErrors: 3,
      maxGateFailures: 3,
      stuckRounds: 3,
    });
    expect(BUDGET_PROFILES.frontier.maxRounds).toBe(40);
    expect(BUDGET_PROFILES.frontier.maxWallClockMs).toBe(120 * 60_000);
    expect(BUDGET_PROFILES.frontier.maxTotalTokens).toBe(1_500_000);
  });

  it("applies overrides and reports remaining active wall clock", () => {
    const budget = resolveBudget("local", { maxRounds: 2, maxTotalTokens: null });
    expect(budget.maxRounds).toBe(2);
    expect(budget.maxTotalTokens).toBeNull();

    const run = baseRun({
      usage: {
        ...emptyUsage("2026-12-21T12:00:00.000Z"),
        activeMs: 5_000,
        activeSince: "2026-12-21T12:00:00.000Z",
      },
    });
    const now = Date.parse("2026-12-21T12:00:10.000Z");
    expect(remainingWallClockMs(run, now)).toBe(30 * 60_000 - 15_000);
  });

  it("excludes paused time from wall-clock accounting", () => {
    const paused = transition(baseRun(), {
      type: "pause",
      reason: "operator_paused",
      at: "2026-12-21T12:00:05.000Z",
    });
    const later = Date.parse("2026-12-21T12:10:00.000Z");
    expect(remainingWallClockMs(paused, later)).toBe(30 * 60_000 - 5_000);
    expect(checkBudgets(paused, later)).toBeNull();
  });

  it("detects each budget exhaustion reason", () => {
    const now = Date.parse("2026-12-21T12:00:00.000Z");
    expect(
      checkBudgets(
        baseRun({ usage: { ...emptyUsage("2026-12-21T12:00:00.000Z"), roundsCompleted: 12 } }),
        now
      )
    ).toBe("max_rounds");
    expect(
      checkBudgets(
        baseRun({
          budget: resolveBudget("local", { maxWallClockMs: 1000 }),
          usage: {
            ...emptyUsage("2026-12-21T11:59:00.000Z"),
            activeSince: "2026-12-21T11:59:00.000Z",
          },
        }),
        now
      )
    ).toBe("max_wall_clock");
    expect(
      checkBudgets(
        baseRun({
          usage: { ...emptyUsage("2026-12-21T12:00:00.000Z"), totalTokens: 400_000 },
        }),
        now
      )
    ).toBe("max_tokens");
    expect(
      checkBudgets(
        baseRun({
          usage: { ...emptyUsage("2026-12-21T12:00:00.000Z"), consecutiveErrors: 3 },
        }),
        now
      )
    ).toBe("max_consecutive_errors");
    expect(
      checkBudgets(
        baseRun({
          usage: { ...emptyUsage("2026-12-21T12:00:00.000Z"), gateFailures: 3 },
        }),
        now
      )
    ).toBe("max_gate_failures");
  });
});

describe("fingerprints and stuck detection", () => {
  it("hashes canonical tool calls and normalized assistant text", () => {
    const a = fingerprintRound({
      round: 1,
      toolCalls: [
        { name: "fs_write", arguments: { path: "a.txt", content: "x" } },
        { name: "fs_read", arguments: { path: "a.txt" } },
      ],
      assistantText: "Wrote File 12",
      ledgerSize: 1,
      gatePassCount: 0,
    });
    const b = fingerprintRound({
      round: 2,
      toolCalls: [
        { name: "fs_read", arguments: { path: "a.txt" } },
        { name: "fs_write", arguments: { content: "x", path: "a.txt" } },
      ],
      assistantText: "wrote   file 99",
      ledgerSize: 1,
      gatePassCount: 0,
    });
    expect(a.toolCallsHash).toBe(b.toolCallsHash);
    expect(a.outputHash).toBe(b.outputHash);
  });

  it("detects repeated tool calls and no-progress windows", () => {
    const repeated = [1, 2, 3].map((round) =>
      fingerprintRound({
        round,
        toolCalls: [{ name: "fs_read", arguments: { path: "a.txt" } }],
        assistantText: `attempt ${round}`,
        ledgerSize: 0,
        gatePassCount: 0,
      })
    );
    expect(detectStuck(repeated, 3)).toBe("stuck_repeated_tool_calls");

    const idle = [1, 2, 3].map((round) =>
      fingerprintRound({
        round,
        toolCalls: [],
        assistantText: "still thinking",
        ledgerSize: 0,
        gatePassCount: 0,
      })
    );
    expect(detectStuck(idle, 3)).toBe("stuck_no_progress");
    expect(detectStuck(idle.slice(0, 2), 3)).toBeNull();
  });
});

describe("side-effect ledger", () => {
  it("keys entries on Proposal.argsSha256 format", () => {
    const args = { path: "notes.txt", content: "hello" };
    expect(sha256Canonical(args)).toBe(verifySha256Canonical(args));
    expect(sideEffectKey("fs_write", args)).toBe(
      `fs_write:${verifySha256Canonical(args)}`
    );
  });

  it("suppresses succeeded duplicates, allows failed retry, and blocks a second suppression", () => {
    const key = sideEffectKey("fs_write", { path: "a.txt", content: "x" });
    let ledger = recordSideEffect(emptyLedger(), {
      key,
      toolName: "fs_write",
      argsSummary: '{"path":"a.txt"}',
      round: 1,
      at: "2026-12-21T12:00:00.000Z",
      status: "succeeded",
    });
    expect(checkDuplicate(ledger, key)).toMatchObject({
      suppress: true,
      block: false,
    });
    ledger = recordSuppression(ledger, key);
    expect(checkDuplicate(ledger, key)).toMatchObject({
      suppress: true,
      block: true,
    });

    const failedKey = sideEffectKey("fs_write", { path: "b.txt", content: "y" });
    ledger = recordSideEffect(ledger, {
      key: failedKey,
      toolName: "fs_write",
      argsSummary: '{"path":"b.txt"}',
      round: 2,
      at: "2026-12-21T12:01:00.000Z",
      status: "failed",
    });
    expect(checkDuplicate(ledger, failedKey).suppress).toBe(false);
  });
});

describe("persistent run store", () => {
  let dir: string;
  let store: PersistentRunStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-persistent-"));
    store = new PersistentRunStore(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes runs atomically and archives a prior terminal run", () => {
    const first = transition(baseRun(), {
      type: "complete",
      at: "2026-12-21T12:01:00.000Z",
    });
    store.save(first);
    const second = baseRun({
      runId: "pr_bbbbbbbbbbbb",
      createdAt: "2026-12-21T12:02:00.000Z",
      updatedAt: "2026-12-21T12:02:00.000Z",
    });
    store.save(second);
    expect(store.load("sess-1")?.runId).toBe("pr_bbbbbbbbbbbb");
    const archived = fs.readdirSync(path.join(dir, "persistent", "archive"));
    expect(archived.some((name) => name.includes("pr_abcdef123456"))).toBe(true);
    expect(store.listNonTerminal().map((run) => run.runId)).toEqual([
      "pr_bbbbbbbbbbbb",
    ]);
  });

  it("marks corrupt JSON as failed without throwing", () => {
    fs.mkdirSync(path.join(dir, "persistent"), { recursive: true });
    fs.writeFileSync(path.join(dir, "persistent", "sess-bad.json"), "{not-json", "utf8");
    const listed = store.listAll();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.state).toBe("failed");
    expect(listed[0]?.failureMessage).toMatch(/Corrupt/);
    expect(store.listNonTerminal()).toEqual([]);
  });
});

describe("persistent wait", () => {
  it("clamps duration to bounds and remaining wall clock", () => {
    expect(clampWaitDuration(10, 60_000).durationMs).toBe(1_000);
    expect(clampWaitDuration(900_000, 60_000).durationMs).toBe(60_000);
    expect(clampWaitDuration(5_000, 2_500).durationMs).toBe(2_500);
    expect(clampWaitDuration(5_000, 0).durationMs).toBe(0);
  });

  it("interrupts a pending wait without waiting for the timer", async () => {
    const wait = startInterruptibleWait(5_000);
    const started = Date.now();
    wait.interrupt("operator_paused");
    await expect(wait.promise).resolves.toBe("interrupted");
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("clears wait metadata when pausing", () => {
    const paused = transition(
      baseRun({
        waitingUntil: "2026-12-21T12:01:00.000Z",
        waitReason: "backoff",
      }),
      {
        type: "pause",
        reason: "gateway_restarted",
        at: "2026-12-21T12:00:10.000Z",
      }
    );
    expect(paused.state).toBe("paused");
    expect(paused.pauseReason).toBe("gateway_restarted");
    expect(paused.waitingUntil).toBeNull();
    expect(paused.waitReason).toBeNull();
  });
});

describe("read-only specialists", () => {
  it("intersects requested tools with the read-only allowlist", () => {
    expect(intersectReadOnlyTools(["fs_read", "fs_write", "shell_exec", "skill_load"])).toEqual([
      "fs_read",
      "skill_load",
    ]);
    expect(intersectReadOnlyTools(undefined)).toContain("memory_search");
    expect(intersectReadOnlyTools(["persistent_finish"])).toEqual([]);
  });

  it("defaults local to one slot and frontier up to three", () => {
    expect(resolveConcurrencySlots("local")).toBe(1);
    expect(resolveConcurrencySlots("frontier")).toBe(3);
    expect(resolveConcurrencySlots("frontier", 9)).toBe(3);
    expect(resolveConcurrencySlots("local", 2)).toBe(2);
  });

  it("runs local specialists sequentially and frontier specialists concurrently", async () => {
    const local = new SlotQueue({ slots: resolveConcurrencySlots("local") });
    const frontier = new SlotQueue({ slots: resolveConcurrencySlots("frontier") });
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    await Promise.all([
      local.run(async () => {
        await delay(40);
        return 1;
      }),
      local.run(async () => {
        await delay(40);
        return 2;
      }),
    ]);
    expect(local.maxConcurrent).toBe(1);

    await Promise.all([
      frontier.run(async () => {
        await delay(40);
        return 1;
      }),
      frontier.run(async () => {
        await delay(40);
        return 2;
      }),
      frontier.run(async () => {
        await delay(40);
        return 3;
      }),
    ]);
    expect(frontier.maxConcurrent).toBeGreaterThan(1);
  });
});

describe("history compaction", () => {
  it("preserves the contract, recent turns, failing gates, and ledger", () => {
    const turns = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `turn-${index}-${"x".repeat(80)}`,
    }));
    expect(shouldCompactHistory(turns, 200)).toBe(true);
    const compacted = compactHistory({
      turns,
      contract: baseRun().contract,
      gateResults: [
        {
          gateId: "lint",
          round: 2,
          at: "2026-12-21T12:00:00.000Z",
          status: "failed",
          outputExcerpt: "lint failed",
        },
      ],
      ledger: recordSideEffect(emptyLedger(), {
        key: "fs_write:abc",
        toolName: "fs_write",
        argsSummary: '{"path":"note.txt"}',
        round: 1,
        at: "2026-12-21T12:00:00.000Z",
        status: "succeeded",
      }),
      recentTurns: 4,
    });
    expect(compacted.needed).toBe(true);
    expect(compacted.recentTurns).toHaveLength(4);
    expect(compacted.recentTurns[0]?.content).toContain("turn-8-");
    expect(compacted.summary).toContain("Completion contract:");
    expect(compacted.summary).toContain("Write a note");
    expect(compacted.summary).toContain("lint failed");
    expect(compacted.summary).toContain("fs_write");
    expect(compacted.summary).toContain("PolicyEngine");
    expect(compacted.summary).toContain("turn-0-");
  });

  it("keeps the task ledger and checkpoints in the compaction summary", () => {
    const ledger: TaskLedger = {
      planSummary: "Write the note, then verify it",
      steps: [
        {
          id: "write",
          title: "Write note",
          status: "in_progress",
          evidence: [
            {
              kind: "file",
              ref: "note.txt",
              sha256: "abc",
              note: "pre-write hash",
              at: "2026-12-21T12:00:00.000Z",
            },
          ],
          updatedAt: "2026-12-21T12:00:00.000Z",
        },
      ],
      updatedAt: "2026-12-21T12:00:00.000Z",
    };
    const compacted = compactHistory({
      turns: Array.from({ length: 10 }, (_, index) => ({
        role: index % 2 === 0 ? "user" : "assistant",
        content: `turn-${index}-${"y".repeat(40)}`,
      })),
      contract: baseRun().contract,
      gateResults: [],
      ledger: emptyLedger(),
      taskLedger: ledger,
      checkpoints: [
        {
          round: 1,
          snapshotId: "cp_round1",
          createdAt: "2026-12-21T12:00:00.000Z",
          filesCaptured: 2,
          label: "pre-round-1",
          gatePassCount: 0,
        },
      ],
      recentTurns: 3,
    });
    expect(compacted.summary).toContain("Write the note, then verify it");
    expect(compacted.summary).toContain("Write note");
    expect(compacted.summary).toContain("cp_round1");
  });
});

describe("task ledger", () => {
  it("creates, updates steps, and clips evidence notes", () => {
    const created = applyTaskLedgerUpdate(emptyTaskLedger("2026-12-21T12:00:00.000Z"), {
      planSummary: "Ship the note",
      steps: [
        {
          id: "draft",
          title: "Draft the note",
          status: "pending",
        },
      ],
      at: "2026-12-21T12:00:01.000Z",
    });
    expect(created.planSummary).toBe("Ship the note");
    expect(created.steps).toHaveLength(1);
    expect(created.steps[0]?.status).toBe("pending");

    const updated = applyTaskLedgerUpdate(created, {
      steps: [
        {
          id: "draft",
          status: "completed",
          evidence: [
            {
              kind: "file",
              ref: "note.txt",
              note: `${"n".repeat(400)}`,
              at: "2026-12-21T12:00:02.000Z",
            },
          ],
        },
      ],
      at: "2026-12-21T12:00:02.000Z",
    });
    expect(updated.steps[0]?.status).toBe("completed");
    expect(updated.steps[0]?.evidence[0]?.note?.length).toBeLessThanOrEqual(300);
    expect(updated.planSummary).toBe("Ship the note");
  });

  it("rejects unknown step statuses and evidence kinds", () => {
    expect(() =>
      applyTaskLedgerUpdate(emptyTaskLedger("2026-12-21T12:00:00.000Z"), {
        steps: [{ id: "x", title: "X", status: "done" as never }],
        at: "2026-12-21T12:00:01.000Z",
      })
    ).toThrow(/status/i);
    expect(() =>
      applyTaskLedgerUpdate(emptyTaskLedger("2026-12-21T12:00:00.000Z"), {
        steps: [
          {
            id: "x",
            title: "X",
            evidence: [{ kind: "secret" as never, ref: "nope", at: "2026-12-21T12:00:01.000Z" }],
          },
        ],
        at: "2026-12-21T12:00:01.000Z",
      })
    ).toThrow(/kind/i);
  });

  it("preserves taskLedger and checkpoints on the run store", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-task-ledger-"));
    const store = new PersistentRunStore(dir);
    const run = baseRun({
      taskLedger: {
        planSummary: "Keep the plan",
        steps: [
          {
            id: "s1",
            title: "Step one",
            status: "blocked",
            evidence: [],
            updatedAt: "2026-12-21T12:00:00.000Z",
          },
        ],
        updatedAt: "2026-12-21T12:00:00.000Z",
      },
      checkpoints: [
        {
          round: 1,
          snapshotId: "cp_keep",
          createdAt: "2026-12-21T12:00:00.000Z",
          filesCaptured: 1,
          label: "pre-round-1",
          gatePassCount: 0,
        },
      ],
    });
    store.save(run);
    const loaded = store.load("sess-1");
    expect(loaded?.taskLedger?.planSummary).toBe("Keep the plan");
    expect(loaded?.checkpoints?.[0]?.snapshotId).toBe("cp_keep");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
