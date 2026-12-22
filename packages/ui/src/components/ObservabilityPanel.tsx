import { useState } from "react";
import {
  formatUsd,
  spanTone,
  type Phase7Tone,
  type TimelineSpanView,
  type UsageSummaryView,
} from "../phase7Ui.js";
import { IconBolt, IconRefresh } from "./icons.js";
import { SectionTitle, StatCard } from "./primitives.js";

const BADGE_TONES: Record<Phase7Tone, string> = {
  muted: "border-vp-border/80 bg-vp-void/50 text-vp-muted",
  verified: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  block: "border-vp-block/40 bg-vp-block/10 text-vp-block",
  warn: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
};

type ObserveTab = "timeline" | "costs";

function StatusBadge({ status, tone }: { status: string; tone: Phase7Tone }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] ${BADGE_TONES[tone]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export function ObservabilityPanel({
  spans,
  summary,
  onRefresh,
}: {
  spans: TimelineSpanView[];
  summary: UsageSummaryView | null;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<ObserveTab>("timeline");
  const totals = summary?.totals ?? {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    estimatedCostUsd: 0,
    records: 0,
  };

  return (
    <section id="observe" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconBolt />}
          kicker="Run timeline and ledger"
          title="Observability"
          meta={`${spans.length} spans · ${totals.records} usage records`}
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
              value={formatUsd(totals.estimatedCostUsd)}
              tone="verified"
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

        {tab === "timeline" ? (
          <div className="space-y-2">
            {spans.length === 0 ? (
              <p className="text-xs text-vp-muted">No timeline spans recorded yet.</p>
            ) : (
              spans.map((span) => (
                <article
                  key={span.spanId}
                  data-observe-span={span.spanId}
                  className="rounded-xl border border-vp-border/70 bg-vp-void/40 px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-xs text-vp-text">{span.operation}</div>
                    <StatusBadge status={span.status} tone={spanTone(span.status)} />
                  </div>
                  <div className="mt-2 font-mono text-[10px] text-vp-muted">
                    {span.component} · {span.agentId} · {span.durationMs}ms · {span.runId}
                  </div>
                </article>
              ))
            )}
          </div>
        ) : null}

        {tab === "costs" ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs" data-observe-costs="table">
              <thead className="font-mono text-[10px] uppercase tracking-[0.14em] text-vp-muted">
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
                    <td className="px-2 py-2">{formatUsd(row.estimatedCostUsd)}</td>
                  </tr>
                ))}
                {(summary?.byModel ?? []).map((row) => (
                  <tr key={`model:${row.key}`} data-cost-model={row.key}>
                    <td className="px-2 py-2 text-vp-muted">model</td>
                    <td className="px-2 py-2 font-mono text-vp-text">{row.key}</td>
                    <td className="px-2 py-2">{row.inputTokens}</td>
                    <td className="px-2 py-2">{row.outputTokens}</td>
                    <td className="px-2 py-2">{formatUsd(row.estimatedCostUsd)}</td>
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
