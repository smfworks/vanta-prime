import type { SubagentShape } from "../types.js";
import { IconNodes } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export function SubagentsPanel({
  subagents,
  onRefresh,
  onKill,
  onKillAll,
}: {
  subagents: SubagentShape[];
  onRefresh: () => void;
  onKill: (id: string) => void;
  onKillAll: () => void;
}) {
  const running = subagents.filter(
    (child) => child.status === "running" || child.status === "queued"
  );
  return (
    <section id="subagents" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconNodes />}
          kicker="Isolated children"
          title="Subagents"
          meta={`${subagents.length} recorded`}
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onKillAll}
            disabled={running.length === 0}
            className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-[10px] font-medium text-vp-block disabled:opacity-40"
          >
            Kill All
          </button>
        </div>
      </div>
      <div className="vp-scroll max-h-[320px] overflow-y-auto p-5">
        {subagents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
            <div className="text-xs font-medium text-vp-text">No subagents yet</div>
            <div className="mt-1 text-[11px] text-vp-muted">
              Subagents run with a narrowed capability subset. Kill stops a running child immediately.
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {subagents.map((child) => (
              <div
                key={child.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-vp-border/80 bg-vp-void/35 p-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-medium text-vp-text">
                      {child.name ?? child.id}
                    </span>
                    <span className="rounded-full border border-vp-electric/25 bg-vp-electric/[0.06] px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-electric">
                      {child.role}
                    </span>
                    <span className="rounded-full border border-vp-border/80 bg-vp-void/50 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                      {child.isolation ?? child.backend}
                    </span>
                    <span className="rounded-full border border-vp-border/80 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                      {child.status}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[11px] text-vp-muted">{child.task}</div>
                  <div className="mt-1 font-mono text-[9px] text-vp-muted/80">
                    {child.capabilities.length}{" "}
                    {child.capabilities.length === 1 ? "capability" : "capabilities"}
                    {child.usage
                      ? ` · ${child.usage.rounds} rounds · ${child.usage.tokens} tokens · ${child.usage.toolCalls} tools`
                      : ""}
                    {child.killedAt ? ` · killed ${child.killedAt.replace("T", " ").slice(0, 19)}` : ""}
                    {child.terminationVerified === true ? " · termination verified" : ""}
                  </div>
                </div>
                {(child.status === "running" || child.status === "queued") && (
                  <button
                    type="button"
                    onClick={() => onKill(child.id)}
                    className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-vp-block"
                  >
                    Kill
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
