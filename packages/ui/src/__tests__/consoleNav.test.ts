import { describe, expect, it } from "vitest";
import { CONSOLE_SECTIONS, sectionById } from "../consoleNav.js";

describe("console navigation", () => {
  it("exposes labelled operator sections in rail order", () => {
    expect(CONSOLE_SECTIONS.map((section) => section.id)).toEqual([
      "stream",
      "sessions",
      "capabilities",
      "sources",
      "skills",
      "snapshots",
      "scheduler",
      "subagents",
      "audit",
    ]);
    expect(CONSOLE_SECTIONS.map((section) => section.label)).toEqual([
      "Operator Stream",
      "Sessions",
      "Capabilities",
      "Sources",
      "Skills",
      "Snapshots",
      "Schedules",
      "Subagents",
      "Audit",
    ]);
  });

  it("looks up a section by id", () => {
    expect(sectionById("audit")?.label).toBe("Audit");
    expect(sectionById("missing")).toBeUndefined();
  });
});
