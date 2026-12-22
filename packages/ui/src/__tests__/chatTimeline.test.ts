import { describe, expect, it } from "vitest";
import { mergeTimeline } from "../chatTimeline.js";
import type { StreamItem, TranscriptEntry } from "../types.js";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
const message = (role: "user" | "assistant", second: number): TranscriptEntry => ({
  sessionId: "s",
  role,
  content: `${role}-${second}`,
  timestamp: at(second).toISOString(),
});
const event = (id: number, second: number): StreamItem => ({
  id,
  kind: "info",
  text: `event-${second}`,
  at: at(second).getTime(),
});
const text = (rows: ReturnType<typeof mergeTimeline>) =>
  rows.map((row) => (row.type === "message" ? row.entry.content : row.item.text));

describe("chat timeline", () => {
  it("places events between the messages they happened between", () => {
    const rows = mergeTimeline(
      [message("user", 1), message("assistant", 5), message("user", 9)],
      [event(1, 3), event(2, 4), event(3, 12)]
    );
    expect(text(rows)).toEqual([
      "user-1",
      "event-3",
      "event-4",
      "assistant-5",
      "user-9",
      "event-12",
    ]);
  });

  it("never reorders the conversation when clocks disagree", () => {
    expect(text(mergeTimeline([message("user", 8), message("assistant", 2)], []))).toEqual([
      "user-8",
      "assistant-2",
    ]);
  });
});
