import type { Run } from "./botStore.js";
export interface Delta extends Run {
  sequence: number;
  type: string;
  payload?: { delta?: string };
}
export function replay(run: Run, events: Delta[]) {
  return events
    .filter(
      (e) =>
        e.botId === run.botId &&
        e.sessionId === run.sessionId &&
        e.runId === run.runId &&
        e.type === "chat.delta"
    )
    .map((e) => e.payload?.delta)
    .join("");
}
