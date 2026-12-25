import { describe, expect, it } from "vitest";
import { CONSOLE_AREAS, areaBadge, areaById, viewBadge, viewById } from "../consoleNav.js";

describe("console navigation", () => {
  it("has five areas with Chat first", () => {
    expect(CONSOLE_AREAS.map((area) => area.label)).toEqual([
      "Chat",
      "Activity",
      "Automate",
      "Library",
      "Settings",
    ]);
  });

  it("reaches every panel from exactly one view", () => {
    const panels = CONSOLE_AREAS.flatMap((area) => area.views.flatMap((view) => view.panels));
    expect([...panels].sort()).toEqual(
      [
        // The 19 operator panels.
        "agents",
        "audit",
        "capabilities",
        "channels",
        "history",
        "improve",
        "indexes",
        "observe",
        "persistent",
        "plugins",
        "providers",
        "scheduler",
        "sessions",
        "skills",
        "snapshots",
        "sources",
        "stream",
        "subagents",
        "workflows",
        // Views added with the shell.
        "approvals",
        "connection",
        "desk",
      ].sort()
    );
  });

  it("uses one distinct label per view", () => {
    const labels = CONSOLE_AREAS.flatMap((area) => area.views.map((view) => view.label));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("looks up areas and views by id", () => {
    expect(areaById("library")?.label).toBe("Library");
    expect(areaById("missing")).toBeUndefined();
    expect(viewById("activity", "audit")?.label).toBe("Audit");
    expect(viewById("library", "audit")).toBeUndefined();
  });

  it("shows real counts, and hides zero", () => {
    const none = { approvals: 0, sources: 0, jobs: 0, capabilities: 0 };
    for (const area of CONSOLE_AREAS) expect(areaBadge(area.id, none)).toBeNull();

    const counts = { approvals: 2, sources: 1, jobs: 3, capabilities: 4 };
    expect(areaBadge("activity", counts)).toEqual({
      count: 2,
      label: "2 pending approvals",
      tone: "attention",
    });
    expect(areaBadge("library", counts)).toEqual({
      count: 1,
      label: "1 validated source",
      tone: "neutral",
    });
    expect(viewBadge("schedules", counts)?.label).toBe("3 scheduled jobs");
    expect(viewBadge("audit", counts)).toBeNull();
  });
});

import { botTabs } from "../consoleNav.js";
it("separates workspace tabs from installation settings", () => {
  expect(botTabs).toContain("activity");
  expect(botTabs).not.toContain("settings");
});
