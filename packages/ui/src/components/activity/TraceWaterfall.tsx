import { useMemo } from "react";
import {
  buildWaterfall,
  costLabel,
  formatDuration,
  formatUsd,
  isRunningSpan,
  spanError,
  spanSubject,
  type RunTimelineView,
  type TimelineSpanView,
} from "../../phase7Ui.js";
import { Badge, type Tone } from "../primitives.js";

const MAX_INDENT = 8;

export function SpanStatusBadge({ status }: { status: string }) {
  const tones: Record<string, Tone> = {
    ok: "success",
    running: "active",
    denied: "attention",
    error: "danger",
  };
  const labels: Record<string, string> = {
    ok: "OK",
    running: "Running",
    denied: "Denied",
    error: "Error",
  };
  return <Badge tone={tones[status] ?? "neutral"}>{labels[status] ?? status}</Badge>;
}

function barColour(span: TimelineSpanView): string {
  if (span.status === "error") return "bg-vp-block";
  if (span.status === "denied") return "bg-vp-warn";
  return isRunningSpan(span) ? "vp-pulse bg-vp-electric" : "bg-vp-electric";
}

/** One run as nested steps, with bars placed on a shared time axis. */
export function TraceWaterfall({
  runId,
  spans,
  run,
}: {
  runId: string;
  spans: readonly TimelineSpanView[];
  /** Usage for the run. Null while it loads or when it could not be loaded. */
  run: RunTimelineView | null;
}) {
  const { rows, durationMs } = useMemo(() => buildWaterfall(spans), [spans]);
  return (
    <div data-trace={runId} className="space-y-3">
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <div className="flex gap-2">
          <dt className="text-vp-muted">Duration</dt>
          <dd data-trace-duration>{formatDuration(durationMs)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-vp-muted">Steps</dt>
          <dd>{rows.length}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-vp-muted">Estimated cost</dt>
          <dd data-trace-cost>{costLabel(run?.totals)}</dd>
        </div>
        <div className="flex min-w-0 gap-2">
          <dt className="text-vp-muted">Run</dt>
          <dd className="min-w-0 font-mono text-xs leading-6 [overflow-wrap:anywhere]">{runId}</dd>
        </div>
      </dl>

      <ol aria-label="Steps in this run" className="overflow-hidden rounded-[10px] border border-vp-border">
        {rows.map(({ span, depth, offsetPct, widthPct, durationMs: spanMs }) => {
          const running = isRunningSpan(span);
          const error = spanError(span);
          const subject = spanSubject(span);
          return (
            <li
              key={span.spanId}
              data-observe-span={span.spanId}
              data-depth={depth}
              className={`border-b border-vp-border/60 px-3 py-2 last:border-b-0 ${span.status === "error" ? "bg-vp-block/10" : ""}`}
            >
              <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1 md:grid-cols-2">
                <div
                  className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
                  style={{ paddingLeft: `${Math.min(depth, MAX_INDENT)}rem` }}
                >
                  {depth > 0 ? (
                    <span aria-hidden="true" className="text-vp-muted">
                      └
                    </span>
                  ) : null}
                  <span className="sr-only">Level {depth + 1}: </span>
                  <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                    {span.operation}
                  </span>
                  <span className="text-xs text-vp-muted">
                    {span.component}
                    {subject ? ` · ${subject}` : ""}
                  </span>
                </div>
                <div className="flex min-w-0 items-center gap-3">
                  <div aria-hidden="true" className="relative h-2 min-w-0 flex-1 rounded bg-vp-elevated">
                    <div
                      data-span-bar
                      className={`absolute inset-y-0 min-w-0.5 rounded ${barColour(span)}`}
                      style={{
                        left: `min(${offsetPct}%, calc(100% - 2px))`,
                        width: `${widthPct}%`,
                      }}
                    />
                  </div>
                  <span data-span-duration className="w-20 shrink-0 text-right font-mono text-xs">
                    {running ? "running" : formatDuration(spanMs)}
                  </span>
                  {/* A fixed width keeps every bar on the same time axis. */}
                  <span className="w-18 shrink-0">
                    <SpanStatusBadge status={running ? "running" : span.status} />
                  </span>
                </div>
              </div>
              {error ? (
                <p
                  data-span-error
                  className={`mt-1 border-l-2 pl-3 text-sm [overflow-wrap:anywhere] ${
                    span.status === "error"
                      ? "border-vp-block text-vp-block"
                      : "border-vp-warn text-vp-warn"
                  }`}
                >
                  {error}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>

      {run && run.usage.length > 0 ? (
        <ul aria-label="Model usage in this run" className="space-y-1 text-sm text-vp-muted">
          {run.usage.map((record) => (
            <li key={record.recordId} className="[overflow-wrap:anywhere]">
              <span className="font-mono text-xs text-vp-text">{record.model}</span> (
              {record.provider}): {record.inputTokens.toLocaleString()} tokens in,{" "}
              {record.outputTokens.toLocaleString()} out, cost {formatUsd(record.estimatedCostUsd)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
