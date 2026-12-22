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
      "plugins",
      "snapshots",
      "scheduler",
      "subagents",
      "improve",
      "workflows",
      "providers",
      "channels",
      "history",
      "agents",
      "indexes",
      "observe",
      "audit",
    ]);
    expect(CONSOLE_SECTIONS.map((section) => section.label)).toEqual([
      "Operator Stream",
      "Sessions",
      "Capabilities",
      "Sources",
      "Skills",
      "Plugins",
      "Snapshots",
      "Schedules",
      "Subagents",
      "Improve",
      "Workflows & VCS",
      "Providers & Media",
      "External Channels",
      "Scheduler History",
      "Multi-Agent Routing & Messaging",
      "Signed Index & Skill Importers",
      "Observability",
      "Audit",
    ]);
  });

  it("looks up a section by id", () => {
    expect(sectionById("audit")?.label).toBe("Audit");
    expect(sectionById("missing")).toBeUndefined();
  });
});
