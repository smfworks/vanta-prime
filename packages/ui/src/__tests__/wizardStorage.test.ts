import { describe, expect, it } from "vitest";
import { POSTURE_PRESETS } from "@vanta-prime/policy";
import { FIRST_TASKS, firstTasksFor } from "../firstTasks.js";
import {
  explainProviderFailure,
  nextWizardProgress,
  parseWizardProgress,
} from "../wizardStorage.js";

describe("setup progress", () => {
  it("keeps skipping and completing apart", () => {
    expect(nextWizardProgress(null, false, 2)).toEqual({ status: "skipped", step: 2 });
    expect(nextWizardProgress(null, true, 4)).toEqual({ status: "completed" });
    expect(nextWizardProgress({ status: "skipped", step: 1 }, true, 4)).toEqual({
      status: "completed",
    });
    // Closing a wizard that was only reopened to look around.
    expect(nextWizardProgress({ status: "completed" }, false, 1)).toEqual({ status: "completed" });
  });

  it("reads only values it wrote", () => {
    expect(parseWizardProgress("completed")).toEqual({ status: "completed" });
    expect(parseWizardProgress("skipped:3")).toEqual({ status: "skipped", step: 3 });
    for (const value of [null, "", "1", "skipped", "skipped:9", "skipped:4"]) {
      expect(parseWizardProgress(value)).toBeNull();
    }
  });
});

describe("first tasks", () => {
  it("always offers a task that works with every capability off", () => {
    const lockedDown = POSTURE_PRESETS.find((preset) => preset.id === "locked-down")!;
    const tasks = firstTasksFor(lockedDown.capabilities);
    expect(tasks).toHaveLength(FIRST_TASKS.length);
    expect(tasks.map((task) => task.ready)).toEqual([true, true, false]);
    expect(tasks[2]?.capability?.key).toBe("filesystem.readWorkspace");
  });

  it("offers every task once workspace reads are on", () => {
    const observer = POSTURE_PRESETS.find((preset) => preset.id === "observer")!;
    expect(firstTasksFor(observer.capabilities).every((task) => task.ready)).toBe(true);
  });
});

describe("provider failures", () => {
  it("adds a plain explanation and keeps the detail", () => {
    const cases: Array<[string, RegExp]> = [
      ["fetch failed", /Nothing answered at this address/],
      ["This operation was aborted", /did not answer in time/],
      ["Provider test failed (models HTTP 401; completions HTTP 401)", /refused the credentials/],
      ["Provider test failed (models HTTP 404; completions HTTP 404)", /Check the base URL/],
    ];
    for (const [message, hint] of cases) {
      expect(explainProviderFailure(message)).toMatch(hint);
      expect(explainProviderFailure(message)).toContain(message);
    }
    expect(explainProviderFailure("something else")).toBe("something else");
    expect(explainProviderFailure("SECRET_ENV_MISSING: X")).toMatch(/^SECRET_ENV_MISSING/);
  });
});
