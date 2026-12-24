import type { SessionTurnRecord } from "./store.js";
export function exportTranscript(turns: SessionTurnRecord[], format: unknown) {
  if (format === "json") return JSON.stringify(turns, null, 2);
  if (format !== "markdown") throw Error("Unsupported format");
  return turns.map((t) => "## " + t.role + " · " + t.timestamp + "\n\n" + t.content).join("\n\n");
}
