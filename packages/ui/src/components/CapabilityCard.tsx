import type { CapMeta, CapState } from "../types.js";
import { capabilityIcon } from "./icons.js";
import { RISK_DOT, RISK_STYLES } from "./primitives.js";

export function CapabilityCard({
  cap,
  state,
  onToggle,
  onApproval,
}: {
  cap: CapMeta;
  state: CapState;
  onToggle: (enabled: boolean) => void;
  onApproval: (approval: "ask" | "allow") => void;
}) {
  return (
    <div
      className={`group relative overflow-hidden rounded-xl border p-3.5 transition-all duration-200 ${
        state.enabled
          ? "border-vp-electric/45 bg-[linear-gradient(135deg,rgba(0,210,255,0.09),rgba(0,112,243,0.04))] shadow-[0_0_24px_rgba(0,210,255,0.06)]"
          : "border-vp-border/80 bg-vp-void/45 hover:border-vp-electric/25"
      }`}
    >
      {state.enabled && (
        <span className="pointer-events-none absolute right-0 top-0 h-14 w-14 bg-vp-electric/10 blur-2xl" />
      )}
      <div className="relative flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
              state.enabled
                ? "border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                : "border-vp-border bg-vp-surface/60 text-vp-muted"
            }`}
          >
            {capabilityIcon(cap.key)}
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold leading-tight text-vp-text">
              {cap.label}
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-vp-muted/80">
              {cap.key}
            </div>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={state.enabled}
          aria-label={`${state.enabled ? "Disable" : "Enable"} ${cap.label}`}
          onClick={() => onToggle(!state.enabled)}
          className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            state.enabled
              ? "border-vp-electric/70 bg-vp-electric/25"
              : "border-vp-muted/50 bg-vp-void"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full transition-all ${
              state.enabled
                ? "translate-x-[18px] bg-vp-electric shadow-[0_0_10px_rgba(0,210,255,0.8)]"
                : "translate-x-[2px] bg-vp-muted/90"
            }`}
          />
        </button>
      </div>

      <p className="relative mt-3 text-xs leading-5 text-vp-muted">
        {cap.description}
      </p>

      <div className="relative mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-vp-border/60 pt-2.5">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${RISK_STYLES[cap.risk]}`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${RISK_DOT[cap.risk] ?? "bg-vp-muted"}`}
          />
          {cap.risk}
        </span>
        {state.enabled ? (
          <label className="flex items-center gap-1.5 text-[10px] text-vp-muted">
            <span className="font-mono text-[10px] uppercase tracking-wider">
              approval
            </span>
            <select
              value={state.approval}
              onChange={(e) =>
                onApproval(e.target.value as "ask" | "allow")
              }
              className="vp-control rounded-md px-2 py-1 text-[10px]"
            >
              <option value="ask">ask</option>
              <option value="allow">allow</option>
            </select>
          </label>
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-wider text-vp-muted/75">
            standby
          </span>
        )}
      </div>
    </div>
  );
}
