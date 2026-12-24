import { expect, it } from "vitest";
import {
  schedulePreview,
  acceptsEvent,
  normalizeCron,
  type CronJobRecord,
  type BotAutomation,
} from "../index.js";
it("uses bounded schedules and preserves legacy cron ownership", () => {
  const job = normalizeCron({ cronExpr: "0 9 * * *", timezone: "UTC" } as CronJobRecord);
  expect(job.botId).toBe("cron");
  expect(schedulePreview(job.trigger).dates.length).toBe(5);
  expect(() => schedulePreview({ kind: "interval", everySeconds: 1 })).toThrow();
  expect(
    schedulePreview({ kind: "interval", everySeconds: 60 }, new Date(0)).dates[0]
  ).toBe(new Date(60000).toISOString());
});
it("rejects recursive and foreign events", () => {
  const job = {
    id: "one",
    botId: "alpha",
    enabled: true,
    trigger: { kind: "event", eventType: "workflow.completed" },
  } as BotAutomation;
  const event = { botId: "alpha", type: "workflow.completed", fields: {}, ancestry: [] };
  expect(acceptsEvent(job, event)).toBe(true);
  expect(acceptsEvent(job, { ...event, ancestry: ["one"] })).toBe(false);
  expect(acceptsEvent(job, { ...event, botId: "beta" })).toBe(false);
});
