import { BotResourceLink } from "./bots/BotResourceLink.js";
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
import { IconRefresh } from "./icons.js";
import { Button, Card, EmptyState, StatusBadge, Tabs, listItemClass } from "./primitives.js";

const TABS = [
  { id: "jobs", label: "Jobs" },
  { id: "history", label: "Run history" },
  { id: "receipts", label: "Delivery receipts" },
] as const;

type SchedulerHistoryTab = (typeof TABS)[number]["id"];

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
  const visibleRuns = selectedJobId ? runs.filter((run) => run.jobId === selectedJobId) : runs;
  const visibleReceipts = selectedJobId
    ? receipts.filter((receipt) => receipt.jobId === selectedJobId)
    : receipts;

  return (
    <Card
      id="history"
      title="Schedule history"
      description="What ran, what was missed, and what was delivered."
      actions={
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <div className="space-y-4">
        <BotResourceLink section="automations" />
        <p className="text-xs leading-5 text-vp-muted">
          Schedules limited to validated sources must pass a citation check before anything is
          delivered. If the check fails, nothing is sent and the audit log records why.
        </p>

        <Tabs label="Scheduler history views" value={tab} tabs={TABS} onChange={setTab}>
          {tab === "jobs" ? (
            jobs.length === 0 ? (
              <EmptyState title="No scheduled jobs" />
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
                        className={`block w-full cursor-pointer rounded-[10px] border p-3.5 text-left [overflow-wrap:anywhere] ${
                          selected ? "border-vp-electric/40 bg-vp-electric/10" : "border-vp-border"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium text-vp-text">{job.name}</span>
                          <StatusBadge
                            status={policy}
                            tone={policy === "unknown" ? "warn" : "muted"}
                          />
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2 font-mono text-xs text-vp-muted">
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
              <EmptyState title="No durable run history" />
            ) : (
              <ul className="space-y-2">
                {visibleRuns.map((run) => {
                  const citation = citationVerificationStatus(run);
                  return (
                    <li key={run.runId} data-scheduler-run={run.runId} className={listItemClass()}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs text-vp-text">{run.runId}</span>
                        <StatusBadge status={run.status} tone={runTone(run.status)} />
                      </div>
                      <div className="mt-1 font-mono text-xs text-vp-muted">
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
                          <span className="font-mono text-xs text-vp-muted">
                            citations {run.citationCount}
                          </span>
                        ) : null}
                      </div>
                      {run.auditEntryHash ? (
                        <div className="mt-1 font-mono text-xs text-vp-muted">
                          audit {shortHash(run.auditEntryHash)}
                        </div>
                      ) : null}
                      {run.error ? (
                        <div className="mt-1 text-xs text-vp-block">{run.error}</div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}

          {tab === "receipts" ? (
            visibleReceipts.length === 0 ? (
              <EmptyState title="No scheduler delivery receipts" />
            ) : (
              <ul className="space-y-2">
                {visibleReceipts.map((receipt) => (
                  <li
                    key={receipt.receiptId}
                    data-scheduler-receipt={receipt.receiptId}
                    className={listItemClass()}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs text-vp-text">{receipt.receiptId}</span>
                      <StatusBadge status={receipt.host} tone="muted" />
                    </div>
                    <div className="mt-1 font-mono text-xs text-vp-muted">
                      {receipt.channelId} · {receipt.recipient} · output{" "}
                      {shortHash(receipt.outputSha256)}
                      {receipt.httpStatus ? ` · HTTP ${receipt.httpStatus}` : ""}
                    </div>
                    <div
                      data-scheduler-audit={receipt.receiptId}
                      className="mt-1 font-mono text-xs text-vp-muted"
                    >
                      audit {shortHash(receipt.auditEntryHash)}
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </Tabs>
      </div>
    </Card>
  );
}
