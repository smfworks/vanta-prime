import type { Run } from "./botStore.js";
import { replay, type Delta } from "./botEventStore.js";
export function reconcile(
  run: Run,
  cursor: number,
  text: string,
  batch: { cursor: number; resyncRequired: boolean; partial?: string; events: Delta[] }
) {
  const events = batch.events.filter(
    (e) =>
      e.sequence > cursor &&
      e.botId === run.botId &&
      e.sessionId === run.sessionId &&
      e.runId === run.runId
  );
  if (batch.cursor <= cursor) return { cursor, text, steps: [] };
  const steps = events
    .filter((e) => /^chat\.(tool|approval|reasoning)/.test(e.type))
    .map((e) => {
      const p = e.payload as { name?: string; failed?: boolean; summary?: string } | undefined;
      return [e.type.slice(5), p?.name, p?.failed ? "failed" : "", p?.summary?.slice(0, 500)]
        .filter(Boolean)
        .join(" · ");
    });
  return {
    cursor: batch.cursor,
    text: batch.resyncRequired ? (batch.partial ?? text) : text + replay(run, events),
    steps,
  };
}
