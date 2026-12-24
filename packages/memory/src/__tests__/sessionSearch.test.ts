import { it, expect } from "vitest";
import { searchTurns } from "../sessionSearch.js";
import { exportTranscript } from "../sessionExport.js";
it("keeps stable jump indices and original export text", () => {
  const turns = ["first", "Needle"].map((content) => ({
    sessionId: "s",
    agentId: "a",
    role: "user" as const,
    timestamp: "now",
    content,
  }));
  expect(searchTurns(turns, "needle")).toEqual([{ index: 1, preview: "Needle" }]);
  expect(JSON.parse(exportTranscript(turns, "json"))).toEqual(turns);
  expect(exportTranscript(turns, "markdown")).toContain("Needle");
});
