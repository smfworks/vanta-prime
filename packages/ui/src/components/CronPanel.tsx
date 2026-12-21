import type { FormEvent } from "react";
import type { CronShape } from "../types.js";
import { IconCalendar, IconPlus, IconTrash } from "./icons.js";
import { SectionTitle } from "./primitives.js";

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
  return (
    <section
      id="scheduler"
      className="vp-panel overflow-hidden rounded-2xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconCalendar />}
          kicker="Autonomous heartbeat"
          title="Scheduled Jobs"
          meta={`${jobs.length} configured`}
        />
        <span className="hidden rounded-full border border-vp-border/80 bg-vp-void/50 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-muted sm:inline">
          croner · sqlite
        </span>
      </div>
      <div className="p-5">
        {jobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-vp-border/80 bg-vp-surface/60 text-vp-muted">
              <IconCalendar />
            </div>
            <div className="mt-3 text-xs font-medium text-vp-text">
              No scheduled jobs
            </div>
            <div className="mt-1 text-[11px] text-vp-muted">
              Cron output is delivered back into the Operator Stream.
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {jobs.map((job) => (
              <div
                key={job.id}
                className="rounded-xl border border-vp-border/80 bg-vp-void/35 p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          job.enabled
                            ? "bg-vp-verified shadow-[0_0_8px_#00E5A0]"
                            : "bg-vp-muted/50"
                        }`}
                      />
                      <span className="truncate text-xs font-medium text-vp-text">
                        {job.name}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[9px] text-vp-muted/80">
                      <span className="rounded border border-vp-border/80 bg-vp-surface/50 px-1.5 py-0.5">
                        {job.cronExpr}
                      </span>
                      <span className="rounded border border-vp-border/80 bg-vp-surface/50 px-1.5 py-0.5">
                        {job.targetChannel}
                      </span>
                      <span className="text-vp-border">·</span>
                      <span>{job.timezone}</span>
                      {job.regulatoryMode && (
                        <span className="rounded border border-vp-verified/30 bg-vp-verified/[0.06] px-1.5 py-0.5 text-vp-verified">
                          regulatory
                        </span>
                      )}
                    </div>
                    <div className="mt-2 line-clamp-2 text-[11px] leading-5 text-vp-muted">
                      {job.prompt}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onToggle(job.id, !job.enabled)}
                      className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium"
                    >
                      {job.enabled ? "Pause" : "Enable"}
                    </button>
                    <button
                      type="button"
                      onClick={() => onTrigger(job.id)}
                      className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium"
                    >
                      Run
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(job.id)}
                      aria-label={`Delete ${job.name}`}
                      className="vp-button-ghost flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-vp-muted hover:text-vp-block"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <form
          onSubmit={onCreate}
          className="mt-5 space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/35 p-4"
        >
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted">
            <IconPlus className="h-3.5 w-3.5 text-vp-electric" />
            New scheduled job
          </div>
          <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Job name
              </span>
              <input
                value={cronName}
                onChange={(e) => onName(e.target.value)}
                placeholder="Nightly digest"
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Cron expression
              </span>
              <input
                value={cronExpr}
                onChange={(e) => onExpr(e.target.value)}
                placeholder="0 2 * * *"
                className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Target channel
              </span>
              <input
                value={cronChannel}
                onChange={(e) => onChannel(e.target.value)}
                placeholder="web"
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
            <label className="block cursor-pointer">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Regulatory Mode
              </span>
              <span className="flex items-center gap-2 rounded-lg border border-vp-border/70 bg-vp-void/50 px-3 py-2 text-[11px] text-vp-muted">
                <input
                  type="checkbox"
                  checked={cronRegulatory}
                  onChange={(e) => onRegulatory(e.target.checked)}
                  className="accent-[#00D2FF]"
                />
                Require validated sources
              </span>
            </label>
            <label className="block sm:col-span-2 lg:col-span-4">
              <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                Prompt
              </span>
              <input
                value={cronPrompt}
                onChange={(e) => onPrompt(e.target.value)}
                placeholder="Prompt to run"
                className="vp-control w-full rounded-lg px-3 py-2 text-xs"
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[9px] uppercase tracking-wider text-vp-muted/70">
              Cron writes are capability-gated.
            </span>
            <button
              type="submit"
              disabled={!cronName.trim() || !cronPrompt.trim()}
              className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
            >
              Schedule
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
