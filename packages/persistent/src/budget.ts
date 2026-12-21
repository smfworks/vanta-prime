import type {
  BudgetConfig,
  BudgetProfile,
  PersistentBudgetReason,
  PersistentRun,
} from "./types.js";
import {
  CONCURRENCY_SLOTS_MAX,
  CONCURRENCY_SLOTS_MIN,
} from "./types.js";

export const DEFAULT_CONCURRENCY_SLOTS: Record<BudgetProfile, number> = {
  local: 1,
  frontier: 3,
};

export const DEFAULT_COMPACTION_THRESHOLD_CHARS: Record<BudgetProfile, number> = {
  local: 12_000,
  frontier: 24_000,
};

export function resolveConcurrencySlots(
  profile: BudgetProfile,
  value?: unknown
): number {
  const fallback = DEFAULT_CONCURRENCY_SLOTS[profile];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(
    CONCURRENCY_SLOTS_MAX,
    Math.max(CONCURRENCY_SLOTS_MIN, Math.trunc(value))
  );
}

export function resolveCompactionThresholdChars(
  profile: BudgetProfile,
  value?: unknown
): number {
  const fallback = DEFAULT_COMPACTION_THRESHOLD_CHARS[profile];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1_000, Math.trunc(value));
}

export const BUDGET_PROFILES: Record<BudgetProfile, BudgetConfig> = {
  local: {
    maxRounds: 12,
    maxWallClockMs: 30 * 60_000,
    maxTotalTokens: 400_000,
    maxConsecutiveErrors: 3,
    maxGateFailures: 3,
    stuckRounds: 3,
  },
  frontier: {
    maxRounds: 40,
    maxWallClockMs: 120 * 60_000,
    maxTotalTokens: 1_500_000,
    maxConsecutiveErrors: 3,
    maxGateFailures: 3,
    stuckRounds: 3,
  },
};

function positiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

export function resolveBudget(
  profile: BudgetProfile,
  overrides?: Partial<BudgetConfig>
): BudgetConfig {
  const base = BUDGET_PROFILES[profile];
  if (!overrides) return { ...base };
  const maxTotalTokens =
    overrides.maxTotalTokens === null
      ? null
      : overrides.maxTotalTokens === undefined
        ? base.maxTotalTokens
        : Math.max(1, Math.trunc(overrides.maxTotalTokens));
  return {
    maxRounds: positiveInt(overrides.maxRounds, base.maxRounds),
    maxWallClockMs: positiveInt(overrides.maxWallClockMs, base.maxWallClockMs),
    maxTotalTokens,
    maxConsecutiveErrors: positiveInt(
      overrides.maxConsecutiveErrors,
      base.maxConsecutiveErrors
    ),
    maxGateFailures: positiveInt(overrides.maxGateFailures, base.maxGateFailures),
    stuckRounds: positiveInt(overrides.stuckRounds, base.stuckRounds),
  };
}

export function activeElapsedMs(run: PersistentRun, nowMs: number): number {
  let elapsed = run.usage.activeMs;
  if (run.state === "active" && run.usage.activeSince) {
    const started = Date.parse(run.usage.activeSince);
    if (Number.isFinite(started)) {
      elapsed += Math.max(0, nowMs - started);
    }
  }
  return elapsed;
}

/** Remaining active wall-clock budget. Paused time is excluded. */
export function remainingWallClockMs(run: PersistentRun, nowMs: number): number {
  return Math.max(0, run.budget.maxWallClockMs - activeElapsedMs(run, nowMs));
}

export function checkBudgets(
  run: PersistentRun,
  nowMs: number
): PersistentBudgetReason | null {
  if (run.usage.roundsCompleted >= run.budget.maxRounds) return "max_rounds";
  if (activeElapsedMs(run, nowMs) >= run.budget.maxWallClockMs) {
    return "max_wall_clock";
  }
  if (
    run.budget.maxTotalTokens !== null &&
    run.usage.totalTokens >= run.budget.maxTotalTokens
  ) {
    return "max_tokens";
  }
  if (run.usage.consecutiveErrors >= run.budget.maxConsecutiveErrors) {
    return "max_consecutive_errors";
  }
  if (run.usage.gateFailures >= run.budget.maxGateFailures) {
    return "max_gate_failures";
  }
  return null;
}
