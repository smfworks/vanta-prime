import type { AuditShape } from "../types.js";
import { IconLock, IconRefresh, IconShield } from "./icons.js";
import { SectionTitle } from "./primitives.js";

export function AuditPanel({
  audit,
  auditCheck,
  onVerify,
  onRefresh,
}: {
  audit: AuditShape[];
  auditCheck: string;
  onVerify: () => void;
  onRefresh: () => void;
}) {
  return (
    <section id="audit" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <SectionTitle
          icon={<IconLock />}
          kicker="Tamper-evident history"
          title="Policy Audit Trail"
          meta={`${audit.length} recent events`}
        />
        <div className="flex flex-wrap items-center gap-2">
          {auditCheck && (
            <span
              className={`rounded-full border px-2.5 py-1 font-mono text-[9px] uppercase tracking-wider ${
                auditCheck.includes("OK")
                  ? "border-vp-verified/40 bg-vp-verified/[0.07] text-vp-verified"
                  : "border-vp-block/40 bg-vp-block/[0.07] text-vp-block"
              }`}
            >
              {auditCheck}
            </span>
          )}
          <button
            type="button"
            onClick={onVerify}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
          >
            <IconShield className="h-3.5 w-3.5" /> Verify chain
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
          >
            <IconRefresh className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>
      <div className="vp-scroll max-h-[320px] overflow-y-auto">
        {audit.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-5 py-10 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-vp-border/70 bg-vp-void/40 text-vp-muted/70">
              <IconLock className="h-4 w-4" />
            </div>
            <div className="text-xs font-semibold text-vp-text">
              No audit events recorded yet
            </div>
            <div className="max-w-sm text-[11px] leading-5 text-vp-muted">
              Every policy decision, tool call, and approval will appear here as it happens.
            </div>
          </div>
        ) : (
          <div className="divide-y divide-vp-border/50">
            {audit.map((ev) => (
              <div
                key={ev.id}
                className={`flex flex-wrap items-start gap-x-3 gap-y-1 border-l-2 px-5 py-2.5 font-mono text-[10px] leading-5 ${
                  ev.outcome === "allow"
                    ? "border-l-vp-verified/50"
                    : ev.outcome === "block"
                      ? "border-l-vp-block/60"
                      : "border-l-vp-warn/60"
                }`}
              >
                <span className="text-vp-muted/50">#{ev.id}</span>
                <span className="text-vp-muted/70">
                  {ev.timestamp.replace("T", " ").slice(0, 19)}
                </span>
                <span className="font-semibold text-vp-text">
                  {ev.toolName}
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${
                    ev.outcome === "allow"
                      ? "border-vp-verified/30 text-vp-verified"
                      : ev.outcome === "block"
                        ? "border-vp-block/30 text-vp-block"
                        : "border-vp-warn/30 text-vp-warn"
                  }`}
                >
                  {ev.outcome}
                </span>
                <span className="text-vp-muted/60">{ev.hookId}</span>
                {ev.code && (
                  <span
                    className={
                      ev.outcome === "allow"
                        ? "text-vp-verified"
                        : ev.outcome === "block"
                          ? "text-vp-block"
                          : "text-vp-warn"
                    }
                  >
                    {ev.code}
                  </span>
                )}
                {ev.reason && (
                  <span className="w-full text-vp-muted/70">
                    {ev.reason}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
