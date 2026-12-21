import {
  DEFAULT_SUBAGENT_BUDGET,
  type SubagentBudget,
  type SubagentBudgetReason,
  type SubagentRunRecord,
  type SubagentUsage,
} from "./subagent-types.js";

function positiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

export function resolveSubagentBudget(
  overrides?: Partial<SubagentBudget> | unknown
): SubagentBudget {
  const input =
    overrides && typeof overrides === "object" && !Array.isArray(overrides)
      ? (overrides as Partial<SubagentBudget>)
      : {};
  return {
    maxRounds: positiveInt(input.maxRounds, DEFAULT_SUBAGENT_BUDGET.maxRounds),
    maxWallClockMs: positiveInt(
      input.maxWallClockMs,
      DEFAULT_SUBAGENT_BUDGET.maxWallClockMs
    ),
    maxTotalTokens: positiveInt(
      input.maxTotalTokens,
      DEFAULT_SUBAGENT_BUDGET.maxTotalTokens
    ),
    maxToolCalls: positiveInt(input.maxToolCalls, DEFAULT_SUBAGENT_BUDGET.maxToolCalls),
  };
}

export function checkSubagentBudget(
  budget: SubagentBudget,
  usage: SubagentUsage
): SubagentBudgetReason | null {
  if (usage.rounds >= budget.maxRounds) return "max_rounds";
  if (usage.activeMs >= budget.maxWallClockMs) return "max_wall_clock";
  if (usage.tokens >= budget.maxTotalTokens) return "max_tokens";
  if (usage.toolCalls >= budget.maxToolCalls) return "max_tool_calls";
  return null;
}

export function remainingSubagentWallClockMs(
  run: SubagentRunRecord,
  nowMs: number
): number {
  let elapsed = run.usage.activeMs;
  if (run.state === "running" && run.startedAt) {
    const started = Date.parse(run.startedAt);
    if (Number.isFinite(started)) elapsed += Math.max(0, nowMs - started);
  }
  return Math.max(0, run.budget.maxWallClockMs - elapsed);
}
