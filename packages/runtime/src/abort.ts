/**
 * Combine abort signals. Prefers AbortSignal.any (Node 22+) and otherwise
 * forwards abort events with listener cleanup.
 */
export function combineAbortSignals(
  signals: Array<AbortSignal | undefined>
): { signal: AbortSignal; cleanup: () => void } {
  const present = signals.filter((s): s is AbortSignal => Boolean(s));
  if (present.length === 0) {
    const controller = new AbortController();
    return { signal: controller.signal, cleanup: () => undefined };
  }
  if (present.length === 1) {
    return { signal: present[0], cleanup: () => undefined };
  }
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any(present), cleanup: () => undefined };
  }

  const controller = new AbortController();
  const onAbort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  for (const signal of present) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      for (const signal of present) {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
