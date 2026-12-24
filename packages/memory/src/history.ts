export interface HistoryTurn {
  botId?: string;
  role: "user" | "assistant" | "tool" | string;
  content: string;
}

export interface HistoryBudget {
  /** Maximum number of prior conversational turns to keep. */
  maxTurns: number;
  /** Maximum combined character length of kept prior turns. */
  maxChars: number;
}

export const DEFAULT_HISTORY_BUDGET: HistoryBudget = {
  maxTurns: 20,
  maxChars: 24_000,
};

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface CompactionCheckpointRecord {
  botId?: string;
  version: 1;
  sessionId: string;
  compactedThrough: number;
  recentTurnCount: number;
  summary: string;
  createdAt: string;
}

function clampBudget(budget?: Partial<HistoryBudget>): HistoryBudget {
  const maxTurns = Number.isFinite(budget?.maxTurns)
    ? Math.max(0, Math.floor(budget!.maxTurns as number))
    : DEFAULT_HISTORY_BUDGET.maxTurns;
  const maxChars = Number.isFinite(budget?.maxChars)
    ? Math.max(0, Math.floor(budget!.maxChars as number))
    : DEFAULT_HISTORY_BUDGET.maxChars;
  return { maxTurns, maxChars };
}

/**
 * Select a bounded, chronological window of prior user/assistant turns.
 * Oldest turns are dropped first when the turn or character budget is exceeded.
 * The current user message is never included.
 */
export function selectHistoryTurns(
  turns: readonly HistoryTurn[],
  budget?: Partial<HistoryBudget>,
  currentUserMessage?: string
): HistoryMessage[] {
  const limits = clampBudget(budget);
  const conversational: HistoryMessage[] = [];
  for (const turn of turns) {
    if (turn.role !== "user" && turn.role !== "assistant") continue;
    if (typeof turn.content !== "string") continue;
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

  if (limits.maxTurns === 0 || limits.maxChars === 0) return [];

  const selected: HistoryMessage[] = [];
  let chars = 0;
  for (let i = conversational.length - 1; i >= 0; i--) {
    const turn = conversational[i]!;
    if (selected.length >= limits.maxTurns) break;
    const nextChars = chars + turn.content.length;
    if (selected.length > 0 && nextChars > limits.maxChars) break;
    if (selected.length === 0 && turn.content.length > limits.maxChars) {
      selected.push({
        role: turn.role,
        content: turn.content.slice(turn.content.length - limits.maxChars),
      });
      break;
    }
    selected.push(turn);
    chars = nextChars;
  }
  return selected.reverse();
}
