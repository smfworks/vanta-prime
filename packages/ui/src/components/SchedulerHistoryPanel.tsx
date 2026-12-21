import { useState } from "react";
import {
  citationStatusLabel,
  citationVerificationStatus,
  missedPolicyLabel,
  shortHash,
  type Phase6Tone,
  type SchedulerJobView,
  type SchedulerReceiptView,
  type SchedulerRunView,
} from "../phase6Ui.js";
import { IconCalendar, IconRefresh } from "./icons.js";
import { SectionTitle } from "./primitives.js";

const BADGE_TONES: Record<Phase6Tone, string> = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
};

type SchedulerHistoryTab = "jobs" | "history" | "receipts";

function StatusBadge({ status, tone }: { status: string; tone: Phase6Tone }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[tone]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

function runTone(status: string): Phase6Tone {
  if (status === "succeeded") return "verified";
  if (status === "failed" || status === "blocked_lockdown" || status === "blocked_policy") {
    return "block";
  }
  if (status === "skipped_missed") return "warn";
  return "muted";
}

function citationTone(status: ReturnType<typeof citationVerificationStatus>): Phase6Tone {
  switch (status) {
    case "verified":
      return "verified";
    case "failed_closed":
      return "block";
    case "pending":
      return "warn";
    case "not_required":
      return "muted";
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function SchedulerHistoryPanel({
  jobs,
  runs,
  receipts,
  onRefresh,
}: {
  jobs: SchedulerJobView[];
  runs: SchedulerRunView[];
  receipts: SchedulerReceiptView[];
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<SchedulerHistoryTab>("jobs");
  const [selectedJobId, setSelectedJobId] = useState("");
  const visibleRuns = selectedJobId
    ? runs.filter((run) => run.jobId === selectedJobId)
    : runs;
  const visibleReceipts = selectedJobId
    ? receipts.filter((receipt) => receipt.jobId === selectedJobId)
    : receipts;

  return (
    <section id="history" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconCalendar />}
          kicker="Catch-up, citations, and receipts"
          title="Scheduler History"
          meta={`${jobs.length} jobs · ${runs.length} runs · ${receipts.length} receipts`}
        />
        <button
          type="button"
          onClick={onRefresh}
          className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="space-y-4 p-5">
        <p className="text-xs leading-5 text-vp-muted">
          Regulatory Mode jobs must pass citation verification before any external delivery.
          Failed checks send nothing and stay bound in the audit log.
        </p>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Scheduler history views">
          {(
            [
              ["jobs", "Jobs"],
              ["history", "Run history"],
              ["receipts", "Delivery receipts"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "jobs" ? (
          jobs.length === 0 ? (
            <p className="text-xs text-vp-muted">No scheduled jobs.</p>
          ) : (
            <ul className="space-y-2">
              {jobs.map((job) => {
                const policy = missedPolicyLabel(job.missedRunPolicy);
                const selected = selectedJobId === job.id;
                return (
                  <li key={job.id}>
                    <button
                      type="button"
                      data-scheduler-job={job.id}
                      onClick={() => setSelectedJobId(selected ? "" : job.id)}
                      className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left ${
                        selected
                          ? "border-vp-electric/40 bg-vp-electric/10"
                          : "border-vp-border/70 bg-vp-void/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-vp-text">{job.name}</span>
                        <StatusBadge
                          status={policy}
                          tone={policy === "unknown" ? "warn" : "muted"}
                        />
                      </div>
                      <div className="mt-1 flex flex-wrap gap-2 font-mono text-[10px] text-vp-muted">
                        <span>{job.cronExpr}</span>
                        <span>{job.targetChannel}</span>
                        {job.targetRecipient ? <span>{job.targetRecipient}</span> : null}
                        <span data-missed-policy={job.id}>{policy}</span>
                        {typeof job.maxCatchUpRuns === "number" ? (
                          <span>max {job.maxCatchUpRuns}</span>
                        ) : null}
                        {job.regulatoryMode ? <span>regulatory</span> : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}

        {tab === "history" ? (
          visibleRuns.length === 0 ? (
            <p className="text-xs text-vp-muted">No durable run history.</p>
          ) : (
            <ul className="space-y-2">
              {visibleRuns.map((run) => {
                const citation = citationVerificationStatus(run);
                return (
                  <li
                    key={run.runId}
                    data-scheduler-run={run.runId}
                    className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-vp-text">{run.runId}</span>
                      <StatusBadge status={run.status} tone={runTone(run.status)} />
                    </div>
                    <div className="mt-1 font-mono text-[10px] text-vp-muted">
                      job {run.jobId} · missed {run.missedCount}
                      {run.outputSha256 ? ` · output ${shortHash(run.outputSha256)}` : ""}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span data-citation-status={run.runId}>
                        <StatusBadge
                          status={citationStatusLabel(citation)}
                          tone={citationTone(citation)}
                        />
                      </span>
                      {run.regulatoryMode ? (
                        <span className="font-mono text-[10px] text-vp-muted">
                          citations {run.citationCount}
                        </span>
                      ) : null}
                    </div>
                    {run.auditEntryHash ? (
                      <div className="mt-1 font-mono text-[10px] text-vp-muted">
                        audit {shortHash(run.auditEntryHash)}
                      </div>
                    ) : null}
                    {run.error ? (
                      <div className="mt-1 text-[11px] text-vp-block">{run.error}</div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )
        ) : null}

        {tab === "receipts" ? (
          visibleReceipts.length === 0 ? (
            <p className="text-xs text-vp-muted">No scheduler delivery receipts.</p>
          ) : (
            <ul className="space-y-2">
              {visibleReceipts.map((receipt) => (
                <li
                  key={receipt.receiptId}
                  data-scheduler-receipt={receipt.receiptId}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-vp-text">{receipt.receiptId}</span>
                    <StatusBadge status={receipt.host} tone="muted" />
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-vp-muted">
                    {receipt.channelId} · {receipt.recipient} · output{" "}
                    {shortHash(receipt.outputSha256)}
                    {receipt.httpStatus ? ` · HTTP ${receipt.httpStatus}` : ""}
                  </div>
                  <div
                    data-scheduler-audit={receipt.receiptId}
                    className="mt-1 font-mono text-[10px] text-vp-muted"
                  >
                    audit {shortHash(receipt.auditEntryHash)}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    </section>
  );
}
