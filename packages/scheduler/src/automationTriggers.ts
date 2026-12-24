export type AutomationTrigger =
  | { kind: "cron"; expression: string; timezone: string }
  | { kind: "interval"; everySeconds: number }
  | {
      kind: "event";
      eventType: "workflow.completed" | "artifact.created";
      filter?: Record<string, string>;
    };
export interface BotAutomation {
  id: string;
  botId: string;
  name: string;
  trigger: AutomationTrigger;
  action:
    | { kind: "prompt"; prompt: string }
    | { kind: "workflow"; workflowId: string; inputs: Record<string, unknown> };
  enabled: boolean;
  revision: number;
  nextRunAt?: string;
}
export function acceptsEvent(
  job: BotAutomation,
  event: {
    botId: string;
    type: string;
    ancestry: string[];
    fields: Record<string, string>;
  }
) {
  const t = job.trigger;
  return (
    job.enabled &&
    job.botId === event.botId &&
    t.kind === "event" &&
    t.eventType === event.type &&
    event.ancestry.length < 4 &&
    !event.ancestry.includes(job.id) &&
    Object.entries(t.filter ?? {}).every(([k, v]) => event.fields[k] === v)
  );
}
