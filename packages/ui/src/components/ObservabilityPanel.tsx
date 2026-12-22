import { useEffect, useMemo, useRef, useState } from "react";
import {
  costLabel,
  formatDuration,
  summarizeTraces,
  type RunTimelineView,
  type TimelineSpanView,
  type TraceSummary,
  type UsageSummaryView,
} from "../phase7Ui.js";
import { SpanStatusBadge, TraceWaterfall } from "./activity/TraceWaterfall.js";
import { IconBolt, IconRefresh } from "./icons.js";
import { Button, EmptyState, SectionTitle, StatCard, Timestamp } from "./primitives.js";
import { DataTable, type DataColumn } from "./ui/DataTable.js";
import { Select } from "./ui/Select.js";

type ObserveTab = "timeline" | "costs";

const TRACE_COLUMNS: ReadonlyArray<DataColumn<TraceSummary>> = [
  {
    id: "status",
    header: "Status",
    width: "w-24",
    cell: (trace) => <SpanStatusBadge status={trace.status} />,
  },
  {
    id: "run",
    header: "Run",
    cell: (trace) => (
      <>
        <span className="block font-mono text-xs text-vp-text">{trace.title}</span>
        <span className="block text-xs text-vp-muted">
          {trace.agentId} · {trace.spanCount} step{trace.spanCount === 1 ? "" : "s"}
        </span>
      </>
    ),
  },
  {
    id: "duration",
    header: "Duration",
    width: "w-24",
    cell: (trace) => <span className="font-mono text-xs">{formatDuration(trace.durationMs)}</span>,
  },
  {
    id: "started",
    header: "Started",
    width: "w-40",
    wideOnly: true,
    cell: (trace) => (
      <span className="text-xs text-vp-muted">
        <Timestamp value={trace.startedAt} />
      </span>
    ),
  },
];

const STATUS_OPTIONS = [
  { value: "", label: "All runs" },
  { value: "error", label: "With errors" },
  { value: "denied", label: "With denied steps" },
] as const;

function TraceExplorer({
  spans,
  onLoadRun,
}: {
  spans: TimelineSpanView[];
  onLoadRun: (runId: string) => Promise<RunTimelineView>;
}) {
  const [status, setStatus] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [run, setRun] = useState<RunTimelineView | null>(null);
  const loadRun = useRef(onLoadRun);
  loadRun.current = onLoadRun;
  const traces = useMemo(() => summarizeTraces(spans), [spans]);
  const shown = traces.filter(
    (trace) =>
      !status || spans.some((span) => span.runId === trace.runId && span.status === status)
  );
  const selected = shown.find((trace) => trace.runId === selectedId) ?? shown[0];
  const runId = selected?.runId;

  useEffect(() => {
    if (!runId) return;
    let current = true;
    loadRun
      .current(runId)
      .then((next) => current && setRun(next))
      // The steps are already on screen; only the cost stays unknown.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [runId, spans]);

  if (traces.length === 0) {
    return (
      <EmptyState title="No runs recorded yet">
        Each agent turn, workflow and delivery appears here with its steps and timing.
      </EmptyState>
    );
  }
  const loaded = run?.runId === runId ? run : null;
  return (
    <div className="space-y-4">
      <div className="max-w-60">
        <Select label="Show" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
      </div>
      <div className="vp-scroll max-h-80 overflow-y-auto rounded-[10px] border border-vp-border">
        <DataTable
          label="Runs"
          columns={TRACE_COLUMNS}
          rows={shown}
          rowKey={(trace) => trace.runId}
          selectedKey={runId ?? null}
          onSelect={(trace) => setSelectedId(trace.runId)}
          compact
          empty={<EmptyState title="No matching runs" />}
        />
      </div>
      {selected ? (
        <section aria-label={`Trace of ${selected.title}`} className="space-y-3">
          <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{selected.title}</h3>
          <TraceWaterfall
            runId={selected.runId}
            spans={
              loaded?.spans.length ? loaded.spans : spans.filter((span) => span.runId === runId)
            }
            run={loaded}
          />
        </section>
      ) : null}
    </div>
  );
}

export function ObservabilityPanel({
  spans,
  summary,
  onRefresh,
  onLoadRun,
}: {
  spans: TimelineSpanView[];
  summary: UsageSummaryView | null;
  onRefresh: () => void;
  onLoadRun: (runId: string) => Promise<RunTimelineView>;
}) {
  const [tab, setTab] = useState<ObserveTab>("timeline");
  const totals = summary?.totals ?? {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    records: 0,
  };

  return (
    <section id="observe" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconBolt />}
          kicker="What each run did, how long it took and what it cost"
          title="Observability"
          meta={`${spans.length} spans · ${totals.records} usage records`}
        />
        <Button size="sm" onClick={onRefresh}>
          <IconRefresh className="h-3.5 w-3.5" /> Refresh
        </Button>
      </div>

      <div className="space-y-4 p-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div data-observe-stat="input">
            <StatCard label="Input tokens" value={String(totals.inputTokens)} tone="electric" />
          </div>
          <div data-observe-stat="output">
            <StatCard label="Output tokens" value={String(totals.outputTokens)} tone="electric" />
          </div>
          <div data-observe-stat="cached">
            <StatCard label="Cached tokens" value={String(totals.cachedTokens)} tone="muted" />
          </div>
          <div data-observe-stat="cost">
            <StatCard
              label="Estimated cost"
              value={costLabel(totals)}
              tone="muted"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Observability views">
          {(
            [
              ["timeline", "Run timeline"],
              ["costs", "Token & cost"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium ${
                tab === id
                  ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : "vp-button-ghost"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "timeline" ? <TraceExplorer spans={spans} onLoadRun={onLoadRun} /> : null}

        {tab === "costs" ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs" data-observe-costs="table">
              <thead className="text-xs text-vp-muted">
                <tr>
                  <th className="px-2 py-2">Group</th>
                  <th className="px-2 py-2">Key</th>
                  <th className="px-2 py-2">Input</th>
                  <th className="px-2 py-2">Output</th>
                  <th className="px-2 py-2">Cost</th>
                </tr>
              </thead>
              <tbody>
                {(summary?.byAgent ?? []).map((row) => (
                  <tr key={`agent:${row.key}`} data-cost-agent={row.key}>
                    <td className="px-2 py-2 text-vp-muted">agent</td>
                    <td className="px-2 py-2 font-mono text-vp-text">{row.key}</td>
                    <td className="px-2 py-2">{row.inputTokens}</td>
                    <td className="px-2 py-2">{row.outputTokens}</td>
                    <td className="px-2 py-2">{costLabel(row)}</td>
                  </tr>
                ))}
                {(summary?.byModel ?? []).map((row) => (
                  <tr key={`model:${row.key}`} data-cost-model={row.key}>
                    <td className="px-2 py-2 text-vp-muted">model</td>
                    <td className="px-2 py-2 font-mono text-vp-text">{row.key}</td>
                    <td className="px-2 py-2">{row.inputTokens}</td>
                    <td className="px-2 py-2">{row.outputTokens}</td>
                    <td className="px-2 py-2">{costLabel(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(summary?.byAgent.length ?? 0) === 0 ? (
              <p className="mt-2 text-xs text-vp-muted">No token or cost records yet.</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
