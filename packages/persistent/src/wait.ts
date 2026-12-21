import { remainingWallClockMs } from "./budget.js";
import { WAIT_MAX_MS, WAIT_MIN_MS, type PersistentRun } from "./types.js";

export interface ClampedWait {
  durationMs: number;
  remainingWallClockMs: number;
  clamped: boolean;
}

/**
 * Clamp a requested wait into `[WAIT_MIN_MS, WAIT_MAX_MS]`, then shrink it so
 * the wait never extends past the run's remaining active wall-clock budget.
 */
export function clampWaitDuration(
  durationMs: unknown,
  remainingMs: number
): ClampedWait {
  const remaining = Math.max(0, Math.trunc(remainingMs));
  const raw =
    typeof durationMs === "number" && Number.isFinite(durationMs)
      ? Math.trunc(durationMs)
      : WAIT_MIN_MS;
  const bounded = Math.min(WAIT_MAX_MS, Math.max(WAIT_MIN_MS, raw));
  const duration = Math.min(bounded, remaining);
  return {
    durationMs: duration,
    remainingWallClockMs: remaining,
    clamped: duration !== raw,
  };
}

export function clampWaitForRun(
  run: PersistentRun,
  durationMs: unknown,
  nowMs: number
): ClampedWait {
  return clampWaitDuration(durationMs, remainingWallClockMs(run, nowMs));
}

export type WaitOutcome = "completed" | "interrupted";

export interface InterruptibleWaitHandle {
  promise: Promise<WaitOutcome>;
  interrupt: (reason?: string) => void;
}

/**
 * Sleep for `durationMs` unless `signal` aborts or `interrupt()` is called.
 * The timer is always cleared so a cancelled wait cannot stall shutdown.
 */
export function startInterruptibleWait(
  durationMs: number,
  signal?: AbortSignal
): InterruptibleWaitHandle {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolvePromise: (outcome: WaitOutcome) => void = () => undefined;

  const finish = (outcome: WaitOutcome): void => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    resolvePromise(outcome);
  };

  const onAbort = (): void => finish("interrupted");

  const promise = new Promise<WaitOutcome>((resolve) => {
    resolvePromise = resolve;
    if (durationMs <= 0 || signal?.aborted) {
      finish(signal?.aborted ? "interrupted" : "completed");
      return;
    }
    timer = setTimeout(() => finish("completed"), durationMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  return {
    promise,
    interrupt: () => finish("interrupted"),
  };
}
