import type {
  PersistentBlockReason,
  PersistentBudgetReason,
  PersistentPauseReason,
  PersistentRun,
  PersistentRunState,
  PersistentStopReason,
} from "./types.js";

export const TERMINAL_STATES: ReadonlySet<PersistentRunState> = new Set([
  "completed",
  "stopped",
  "budget_exceeded",
  "failed",
]);

export type PersistentEvent =
  | { type: "pause"; reason: PersistentPauseReason; at: string }
  | { type: "resume"; at: string }
  | { type: "block"; reason: PersistentBlockReason; at: string }
  | { type: "complete"; at: string }
  | { type: "stop"; reason: PersistentStopReason; at: string }
  | { type: "budget_exceeded"; reason: PersistentBudgetReason; at: string }
  | { type: "fail"; message: string; at: string };

export class PersistentTransitionError extends Error {
  readonly code = "INVALID_TRANSITION";

  constructor(message: string) {
    super(message);
    this.name = "PersistentTransitionError";
  }
}

export function isTerminalState(state: PersistentRunState): boolean {
  return TERMINAL_STATES.has(state);
}

function accumulateActiveTime(run: PersistentRun, at: string): PersistentRun {
  if (!run.usage.activeSince) return run;
  const started = Date.parse(run.usage.activeSince);
  const ended = Date.parse(at);
  const delta =
    Number.isFinite(started) && Number.isFinite(ended)
      ? Math.max(0, ended - started)
      : 0;
  return {
    ...run,
    usage: {
      ...run.usage,
      activeMs: run.usage.activeMs + delta,
      activeSince: null,
    },
  };
}

function clearReasons(run: PersistentRun): PersistentRun {
  const next = { ...run };
  delete next.pauseReason;
  delete next.blockReason;
  delete next.budgetReason;
  delete next.stopReason;
  delete next.failureMessage;
  return next;
}

export function clearWaitMetadata(run: PersistentRun): PersistentRun {
  return {
    ...run,
    waitingUntil: null,
    waitReason: null,
  };
}

function assertNotTerminal(run: PersistentRun, event: PersistentEvent): void {
  if (isTerminalState(run.state)) {
    throw new PersistentTransitionError(
      `Run ${run.runId} is ${run.state} and cannot accept '${event.type}'.`
    );
  }
}

/**
 * Pure state transition. Terminal states never change. Resume is allowed
 * only from paused or blocked; resume from blocked clears the fingerprint
 * window so stuck detection starts fresh.
 */
export function transition(run: PersistentRun, event: PersistentEvent): PersistentRun {
  assertNotTerminal(run, event);

  switch (event.type) {
    case "pause": {
      if (run.state !== "active") {
        throw new PersistentTransitionError(
          `pause is only valid from active (current: ${run.state}).`
        );
      }
      const paused = accumulateActiveTime(clearWaitMetadata(run), event.at);
      return {
        ...clearReasons(paused),
        state: "paused",
        pauseReason: event.reason,
        updatedAt: event.at,
      };
    }
    case "resume": {
      if (run.state !== "paused" && run.state !== "blocked") {
        throw new PersistentTransitionError(
          `resume is only valid from paused or blocked (current: ${run.state}).`
        );
      }
      const resumed = clearReasons(clearWaitMetadata(run));
      return {
        ...resumed,
        state: "active",
        fingerprints: run.state === "blocked" ? [] : run.fingerprints,
        usage: {
          ...resumed.usage,
          activeSince: event.at,
        },
        updatedAt: event.at,
      };
    }
    case "block": {
      if (run.state !== "active") {
        throw new PersistentTransitionError(
          `block is only valid from active (current: ${run.state}).`
        );
      }
      const blocked = accumulateActiveTime(clearWaitMetadata(run), event.at);
      return {
        ...clearReasons(blocked),
        state: "blocked",
        blockReason: event.reason,
        updatedAt: event.at,
      };
    }
    case "complete": {
      if (run.state !== "active") {
        throw new PersistentTransitionError(
          `complete is only valid from active (current: ${run.state}).`
        );
      }
      const completed = accumulateActiveTime(clearWaitMetadata(run), event.at);
      const next = {
        ...clearReasons(completed),
        state: "completed" as const,
        updatedAt: event.at,
      };
      delete next.pendingFinish;
      return next;
    }
    case "stop": {
      if (run.state !== "active" && run.state !== "paused" && run.state !== "blocked") {
        throw new PersistentTransitionError(
          `stop is only valid from active, paused, or blocked (current: ${run.state}).`
        );
      }
      const stopped =
        run.state === "active"
          ? accumulateActiveTime(clearWaitMetadata(run), event.at)
          : clearWaitMetadata(run);
      return {
        ...clearReasons(stopped),
        state: "stopped",
        stopReason: event.reason,
        updatedAt: event.at,
      };
    }
    case "budget_exceeded": {
      if (run.state !== "active") {
        throw new PersistentTransitionError(
          `budget_exceeded is only valid from active (current: ${run.state}).`
        );
      }
      const exceeded = accumulateActiveTime(clearWaitMetadata(run), event.at);
      return {
        ...clearReasons(exceeded),
        state: "budget_exceeded",
        budgetReason: event.reason,
        updatedAt: event.at,
      };
    }
    case "fail": {
      const failed =
        run.state === "active"
          ? accumulateActiveTime(clearWaitMetadata(run), event.at)
          : clearWaitMetadata(run);
      return {
        ...clearReasons(failed),
        state: "failed",
        failureMessage: event.message,
        updatedAt: event.at,
      };
    }
    default: {
      const exhaustive: never = event;
      throw new PersistentTransitionError(
        `Unknown persistent event: ${JSON.stringify(exhaustive)}`
      );
    }
  }
}
