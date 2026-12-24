import { Cron } from "croner";
import type { AutomationTrigger } from "./automationTriggers.js";
export function schedulePreview(t: AutomationTrigger, now = new Date()) {
  let dates: Date[] = [];
  if (
    t.kind === "cron" &&
    typeof t.expression === "string" &&
    typeof t.timezone === "string"
  ) {
    const cron = new Cron(t.expression, { timezone: t.timezone, paused: true });
    dates = cron.nextRuns(5, now);
  } else if (
    t.kind === "interval" &&
    Number.isSafeInteger(t.everySeconds) &&
    t.everySeconds >= 60 &&
    t.everySeconds <= 31536000
  ) {
    dates = Array.from(
      { length: 5 },
      (_, i) => new Date(now.getTime() + 1000 * (i + 1) * t.everySeconds)
    );
  } else if (
    t.kind !== "event" ||
    !["workflow.completed", "artifact.created"].includes(t.eventType)
  )
    throw new Error("Unsupported trigger");
  const timezone = t.kind === "cron" ? t.timezone : "UTC";
  return {
    timezone,
    dates: dates.map((d) => d.toISOString()),
    local: dates.map((d) =>
      d.toLocaleString("en", { timeZone: timezone, timeZoneName: "short" })
    ),
    missed: "skip",
    concurrency: "skip-overlap",
  };
}
