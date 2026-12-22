import type { StreamItem, TranscriptEntry } from "./types.js";

export type TimelineRow =
  | { type: "message"; key: string; entry: TranscriptEntry }
  | { type: "event"; key: string; item: StreamItem };

/**
 * Interleaves saved messages with live events, oldest first. Each list keeps
 * its own order, so clock differences between the browser and the gateway can
 * never reorder the conversation itself.
 */
export function mergeTimeline(
  transcript: readonly TranscriptEntry[],
  events: readonly StreamItem[]
): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let next = 0;
  transcript.forEach((entry, index) => {
    const at = Date.parse(entry.timestamp);
    while (next < events.length && events[next]!.at < at) {
      const item = events[next++]!;
      rows.push({ type: "event", key: `event-${item.id}`, item });
    }
    rows.push({ type: "message", key: `message-${index}`, entry });
  });
  for (; next < events.length; next++) {
    const item = events[next]!;
    rows.push({ type: "event", key: `event-${item.id}`, item });
  }
  return rows;
}
