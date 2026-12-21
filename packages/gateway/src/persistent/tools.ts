import type { RegisteredTool } from "@vanta-prime/runtime";
import type { PersistentDriver } from "./driver.js";

export function isPersistentToolOriginAllowed(
  origin: string | undefined,
  sessionId: string
): boolean {
  if (!origin) return false;
  if (sessionId.startsWith("cron_")) return false;
  if (origin === "cron" || origin.startsWith("defender:") || origin === "subagent") {
    return false;
  }
  return origin === "operator_console" || origin === "human_turn" || origin === "operator";
}

export function buildPersistentTools(input: {
  origin: string | undefined;
  sessionId: string;
  driver: PersistentDriver;
}): RegisteredTool[] {
  if (!input.driver.hasActiveRun(input.sessionId)) return [];
  if (!isPersistentToolOriginAllowed(input.origin, input.sessionId)) return [];

  return [
    {
      name: "persistent_finish",
      description:
        "Report that the persistent run's completion contract is satisfied. Provide a short summary. Plain text never completes a persistent run.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "What was completed." },
        },
        required: ["summary"],
      },
      execute: async (args) => {
        const summary = typeof args.summary === "string" ? args.summary.trim() : "";
        if (!summary) {
          throw new Error("Argument 'summary' must be a non-empty string.");
        }
        return input.driver.recordFinish(input.sessionId, summary);
      },
    },
    {
      name: "persistent_pause",
      description: "Pause the active persistent run and wait for the operator.",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string", description: "Optional pause note." },
        },
      },
      execute: async () => input.driver.modelPause(input.sessionId),
    },
    {
      name: "persistent_status",
      description: "Return the current persistent run state, budget usage, and contract.",
      parameters: { type: "object", properties: {} },
      execute: async () => JSON.stringify(input.driver.status(input.sessionId)),
    },
  ];
}
