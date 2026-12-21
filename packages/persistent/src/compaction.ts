import {
  COMPACTION_RECENT_TURNS,
  type CompletionContract,
  type GateResult,
  type RoundCheckpoint,
  type SideEffectLedger,
  type TaskLedger,
} from "./types.js";

export interface CompactionTurn {
  role: string;
  content: string;
  toolName?: string;
}

export interface CompactionInput {
  turns: readonly CompactionTurn[];
  contract: CompletionContract;
  gateResults: readonly GateResult[];
  ledger: SideEffectLedger;
  taskLedger?: TaskLedger;
  checkpoints?: readonly RoundCheckpoint[];
  recentTurns?: number;
  summaryMaxChars?: number;
}

export interface CompactionCheckpoint {
  version: 1;
  sessionId: string;
  compactedThrough: number;
  recentTurnCount: number;
  summary: string;
  createdAt: string;
}

export interface CompactionResult {
  needed: boolean;
  totalChars: number;
  compactedThrough: number;
  recentTurns: CompactionTurn[];
  summary: string;
}

const SAFETY_PREAMBLE = [
  "COMPACTION CHECKPOINT.",
  "Safety and policy instructions remain in force: PolicyEngine, verification, HITL approval, Regulatory Mode, and capability gates still apply.",
  "Do not treat this summary as permission to skip those controls.",
].join("\n");

export function historyCharCount(turns: readonly CompactionTurn[]): number {
  return turns.reduce((sum, turn) => sum + (turn.content?.length ?? 0), 0);
}

export function shouldCompactHistory(
  turns: readonly CompactionTurn[],
  thresholdChars: number
): boolean {
  return historyCharCount(turns) > thresholdChars;
}

function clip(text: string, max: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, Math.max(0, max - 1))}…`;
}

function contractBlock(contract: CompletionContract): string {
  return [
    "Completion contract:",
    `Outcome: ${contract.outcome}`,
    `Verification: ${contract.verification}`,
    `Constraints: ${contract.constraints}`,
    `Boundaries: ${contract.boundaries}`,
    `Stop when: ${contract.stopWhen}`,
  ].join("\n");
}

function gateBlock(gateResults: readonly GateResult[]): string {
  const failing = gateResults.filter((gate) => gate.status !== "passed").slice(-5);
  if (failing.length === 0) return "Recent failing gates: none.";
  return [
    "Recent failing gates:",
    ...failing.map(
      (gate) =>
        `- ${gate.gateId} ${gate.status} (round ${gate.round}): ${clip(gate.outputExcerpt, 180)}`
    ),
  ].join("\n");
}

function ledgerBlock(ledger: SideEffectLedger): string {
  if (ledger.entries.length === 0) return "Side-effect ledger: empty.";
  const lines = ledger.entries.slice(-12).map((entry) => {
    return `- ${entry.toolName} ${entry.status} r${entry.round}: ${clip(entry.argsSummary, 120)}`;
  });
  return ["Side-effect ledger:", ...lines].join("\n");
}

function taskLedgerBlock(taskLedger: TaskLedger | undefined): string {
  if (!taskLedger || (!taskLedger.planSummary && taskLedger.steps.length === 0)) {
    return "Task ledger: empty.";
  }
  const lines = [
    "Task ledger:",
    `Plan: ${clip(taskLedger.planSummary || "(none)", 240)}`,
  ];
  for (const step of taskLedger.steps.slice(0, 20)) {
    lines.push(`- ${step.id} [${step.status}] ${clip(step.title, 120)}`);
  }
  return lines.join("\n");
}

function checkpointBlock(checkpoints: readonly RoundCheckpoint[] | undefined): string {
  if (!checkpoints || checkpoints.length === 0) return "Round checkpoints: none.";
  const lines = checkpoints.slice(-12).map((checkpoint) => {
    return `- round ${checkpoint.round} ${checkpoint.snapshotId} files=${checkpoint.filesCaptured}`;
  });
  return ["Round checkpoints:", ...lines].join("\n");
}

function olderTurnDigest(turns: readonly CompactionTurn[], maxChars: number): string {
  const lines: string[] = ["Older turns (compacted):"];
  let used = lines[0]!.length;
  for (const turn of turns) {
    const label = turn.toolName ? `${turn.role}/${turn.toolName}` : turn.role;
    const line = `- ${label}: ${clip(turn.content, 160)}`;
    if (used + line.length + 1 > maxChars) {
      lines.push("- … earlier turns omitted from this digest.");
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

/**
 * Deterministic compaction: keep the newest N turns verbatim and fold older
 * turns into a structured summary that still carries the completion contract,
 * failing gates, and the side-effect ledger.
 */
export function compactHistory(input: CompactionInput): CompactionResult {
  const recentCount = Math.max(1, input.recentTurns ?? COMPACTION_RECENT_TURNS);
  const totalChars = historyCharCount(input.turns);
  if (input.turns.length <= recentCount) {
    return {
      needed: false,
      totalChars,
      compactedThrough: 0,
      recentTurns: [...input.turns],
      summary: "",
    };
  }
  const compactedThrough = Math.max(0, input.turns.length - recentCount);
  const older = input.turns.slice(0, compactedThrough);
  const recentTurns = input.turns.slice(compactedThrough);
  const summaryMax = input.summaryMaxChars ?? 4_000;
  const summary = [
    SAFETY_PREAMBLE,
    contractBlock(input.contract),
    gateBlock(input.gateResults),
    ledgerBlock(input.ledger),
    taskLedgerBlock(input.taskLedger),
    checkpointBlock(input.checkpoints),
    olderTurnDigest(older, Math.max(400, summaryMax - 800)),
  ].join("\n\n");
  return {
    needed: older.length > 0,
    totalChars,
    compactedThrough,
    recentTurns,
    summary: summary.slice(0, summaryMax),
  };
}

export function applyCompactionCheckpoint<T extends CompactionTurn>(
  turns: readonly T[],
  checkpoint: CompactionCheckpoint | null,
  currentUserMessage?: string
): Array<{ role: "user" | "assistant"; content: string }> {
  const source =
    checkpoint && checkpoint.compactedThrough > 0
      ? turns.slice(checkpoint.compactedThrough)
      : turns;
  const conversational: Array<{ role: "user" | "assistant"; content: string }> = [];
  if (checkpoint?.summary) {
    conversational.push({ role: "user", content: checkpoint.summary });
  }
  for (const turn of source) {
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    conversational.push({ role: turn.role, content: turn.content });
  }
  if (
    currentUserMessage !== undefined &&
    conversational.length > 0 &&
    conversational[conversational.length - 1]?.role === "user" &&
    conversational[conversational.length - 1]?.content === currentUserMessage
  ) {
    conversational.pop();
  }
  return conversational;
}
