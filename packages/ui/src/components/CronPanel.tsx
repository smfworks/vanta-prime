import { BotResourceLink } from "./bots/BotResourceLink.js";
import type { FormEvent } from "react";
import { CRON_PRESETS, describeCron } from "../cronText.js";
import type { CronShape } from "../types.js";
import { IconClock } from "./icons.js";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Select,
  StatusBadge,
  Switch,
  TextArea,
  TextField,
  Timestamp,
  listItemClass,
} from "./primitives.js";

function cronSummary(expr: string, timezone: string): string {
  const description = describeCron(expr, timezone);
  return description.kind === "described" ? description.text : `Custom schedule (${timezone})`;
}

function JobRow({
  job,
  onToggle,
  onTrigger,
  onDelete,
}: {
  job: CronShape;
  onToggle: (id: string, enabled: boolean) => void;
  onTrigger: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <li
      data-cron-job={job.id}
      className={`${listItemClass()} flex flex-wrap items-start justify-between gap-3`}
    >
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">{job.name}</h3>
          <StatusBadge
            status={job.enabled ? "active" : "paused"}
            tone={job.enabled ? "verified" : "muted"}
          />
          {job.regulatoryMode ? <Badge>Validated sources only</Badge> : null}
        </div>
        <p data-cron-text className="mt-1 text-sm">
          {cronSummary(job.cronExpr, job.timezone)}
        </p>
        <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-vp-muted">
          {job.nextRunAt ? (
            <span data-cron-next>
              Next run <Timestamp value={job.nextRunAt} /> your time
            </span>
          ) : null}
          {job.lastRunAt ? (
            <span>
              Last run <Timestamp value={job.lastRunAt} />
            </span>
          ) : null}
          <span>Delivers to {job.targetChannel}</span>
          <span className="font-mono">{job.cronExpr}</span>
        </p>
        <p className="mt-2 line-clamp-2 text-xs leading-5 text-vp-muted">{job.prompt}</p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button size="sm" aria-label={`Run now: ${job.name}`} onClick={() => onTrigger(job.id)}>
          Run now
        </Button>
        <Button
          size="sm"
          aria-label={`${job.enabled ? "Pause" : "Resume"} ${job.name}`}
          onClick={() => onToggle(job.id, !job.enabled)}
        >
          {job.enabled ? "Pause" : "Resume"}
        </Button>
        <Button
          size="sm"
          variant="danger"
          aria-label={`Delete ${job.name}`}
          onClick={() => onDelete(job.id)}
        >
          Delete
        </Button>
      </div>
    </li>
  );
}

export function CronPanel({
  jobs,
  cronName,
  cronExpr,
  cronChannel,
  cronRegulatory,
  cronPrompt,
  onName,
  onExpr,
  onChannel,
  onRegulatory,
  onPrompt,
  onCreate,
  onToggle,
  onTrigger,
  onDelete,
}: {
  jobs: CronShape[];
  cronName: string;
  cronExpr: string;
  cronChannel: string;
  cronRegulatory: boolean;
  cronPrompt: string;
  onName: (value: string) => void;
  onExpr: (value: string) => void;
  onChannel: (value: string) => void;
  onRegulatory: (value: boolean) => void;
  onPrompt: (value: string) => void;
  onCreate: (event: FormEvent) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onTrigger: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  // The gateway runs new schedules in UTC unless it is told otherwise.
  const description = describeCron(cronExpr, "UTC");
  const preset = CRON_PRESETS.find((item) => item.expr === cronExpr.trim());

  return (
    <Card
      id="scheduler"
      title="Schedules"
      description="Prompts the agent runs on its own, at the times you set."
    >
      {jobs.length === 0 ? (
        <EmptyState title="No schedules yet">
          Create one below. Results are delivered to the channel you choose.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {jobs.map((job) => (
            <JobRow
              key={job.id}
              job={job}
              onToggle={onToggle}
              onTrigger={onTrigger}
              onDelete={onDelete}
            />
          ))}
        </ul>
      )}

      <form onSubmit={onCreate} className="mt-6 space-y-4 border-t border-vp-border pt-5">
        <h3 className="text-sm font-semibold">New schedule</h3>
        <BotResourceLink section="automations" />
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <TextField label="Name" value={cronName} onChange={onName} placeholder="Nightly digest" />
          <TextField
            label="Deliver to"
            value={cronChannel}
            onChange={onChannel}
            placeholder="web"
          />
          <Select
            label="How often"
            value={preset?.expr ?? ""}
            options={[
              ...CRON_PRESETS.map((item) => ({ value: item.expr, label: item.label })),
              { value: "", label: "Custom" },
            ]}
            onChange={(expr) => {
              if (expr) onExpr(expr);
            }}
          />
          <TextField
            label="Cron expression"
            mono
            value={cronExpr}
            onChange={onExpr}
            placeholder="0 2 * * *"
            error={description.kind === "invalid" ? description.reason : undefined}
          />
        </div>
        <p
          role="status"
          data-cron-preview={description.kind}
          className="flex items-center gap-2 text-sm"
        >
          <IconClock className="h-4 w-4 shrink-0 text-vp-muted" />
          {description.kind === "described"
            ? description.text
            : description.kind === "custom"
              ? "Custom schedule. The gateway checks it when you save, and then shows the next run."
              : "Enter a valid schedule to see when it runs."}
        </p>
        <TextArea
          label="Prompt"
          value={cronPrompt}
          onChange={onPrompt}
          placeholder="Summarize yesterday's changes"
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Switch
            label="Validated sources only"
            title="Every answer must cite a validated source, or nothing is delivered"
            checked={cronRegulatory}
            onChange={onRegulatory}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={!cronName.trim() || !cronPrompt.trim() || description.kind === "invalid"}
          >
            Create schedule
          </Button>
        </div>
      </form>
    </Card>
  );
}
