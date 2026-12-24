import { Cron } from "croner";

export const MISSED_RUN_POLICIES = ["skip", "run_once", "catch_up"] as const;
export type MissedRunPolicy = (typeof MISSED_RUN_POLICIES)[number];

export const DEFAULT_MAX_CATCH_UP_RUNS = 3;
/** Hard ceiling so catch-up can never become an unbounded replay. */
export const MAX_CATCH_UP_RUNS_CEILING = 25;
export const MISSED_SCAN_CAP = 500;

export function isMissedRunPolicy(value: unknown): value is MissedRunPolicy {
  return value === "skip" || value === "run_once" || value === "catch_up";
}

export function clampCatchUpRuns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_CATCH_UP_RUNS;
  if (!Number.isInteger(value) || value < 1 || value > MAX_CATCH_UP_RUNS_CEILING) {
    throw new Error(
      `maxCatchUpRuns must be an integer from 1 to ${MAX_CATCH_UP_RUNS_CEILING}.`
    );
  }
  return value;
}

/**
 * Cron slots strictly after `after` and strictly before `untilExclusive`.
 * Iteration is capped so a long outage cannot loop without bound.
 */
export function enumerateMissedSlots(
  cronExpr: string,
  timezone: string,
  after: Date,
  untilExclusive: Date,
  cap = MISSED_SCAN_CAP
): { slots: Date[]; truncated: boolean } {
  const cron = new Cron(cronExpr, { timezone, paused: true });
  const slots: Date[] = [];
  let cursor = after;
  let truncated = false;
  try {
    for (let i = 0; i < cap; i += 1) {
      const next = cron.nextRun(cursor);
      if (!next || next.getTime() >= untilExclusive.getTime()) break;
      if (next.getTime() <= cursor.getTime()) {
        cursor = new Date(cursor.getTime() + 1000);
        continue;
      }
      slots.push(next);
      cursor = next;
    }
    if (slots.length >= cap) {
      const extra = cron.nextRun(cursor);
      if (extra && extra.getTime() < untilExclusive.getTime()) truncated = true;
    }
  } finally {
    cron.stop();
  }
  return { slots, truncated };
}

export interface MissedPlan {
  /** Slots that should execute. For run_once this is a single coalesced slot. */
  execute: Date[];
  skip: Date[];
  coalesced: boolean;
  missedCount: number;
  truncated: boolean;
}

export function planMissedRuns(
  slots: readonly Date[],
  policy: MissedRunPolicy,
  maxCatchUpRuns: number,
  truncated = false
): MissedPlan {
  const missedCount = slots.length;
  switch (policy) {
    case "skip":
      return { execute: [], skip: [...slots], coalesced: false, missedCount, truncated };
    case "run_once":
      return {
        execute: slots.length > 0 ? [slots[slots.length - 1]!] : [],
        skip: [],
        coalesced: slots.length > 0,
        missedCount,
        truncated,
      };
    case "catch_up": {
      const cap = Math.min(
        Math.max(1, maxCatchUpRuns),
        MAX_CATCH_UP_RUNS_CEILING
      );
      if (slots.length <= cap) {
        return {
          execute: [...slots],
          skip: [],
          coalesced: false,
          missedCount,
          truncated,
        };
      }
      const skipCount = slots.length - cap;
      return {
        execute: slots.slice(skipCount),
        skip: slots.slice(0, skipCount),
        coalesced: false,
        missedCount,
        truncated,
      };
    }
    default: {
      const neverPolicy: never = policy;
      throw new Error(`Unknown missed-run policy: ${String(neverPolicy)}`);
    }
  }
}

export function automationDue(next: string | undefined, now = Date.now()) {
  return !!next && Date.parse(next) <= now;
}
