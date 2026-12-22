import {
  MODE_LABELS,
  availableModes,
  canAlwaysAllow,
  capabilityHelp,
  capabilityMode,
  type CapabilityMode,
} from "../capabilityGroups.js";
import type { CapMeta, CapState } from "../types.js";
import { capabilityIcon } from "./icons.js";
import { RISK_DOT, RISK_STYLES } from "./primitives.js";
import { SegmentedControl } from "./ui/SegmentedControl.js";

export function CapabilityCard({
  cap,
  state,
  highlighted,
  disabled,
  onMode,
}: {
  cap: CapMeta;
  state: CapState | undefined;
  /** Opened from a blocked tool. */
  highlighted: boolean;
  disabled: boolean;
  onMode: (mode: CapabilityMode) => void;
}) {
  const mode = capabilityMode(cap.key, state);
  const { summary, example } = capabilityHelp(cap);
  return (
    <li
      data-capability={cap.key}
      data-mode={mode}
      data-highlighted={highlighted || undefined}
      className={`flex min-w-0 flex-col gap-3 rounded-[10px] border p-3.5 ${
        highlighted
          ? "border-vp-electric ring-2 ring-vp-electric/40"
          : mode === "off"
            ? "border-vp-border"
            : "border-vp-electric/40"
      }`}
    >
      <div className="flex items-start gap-2.5">
        <span className={`mt-0.5 shrink-0 ${mode === "off" ? "text-vp-muted" : "text-vp-electric"}`}>
          {capabilityIcon(cap.key)}
        </span>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm leading-tight font-semibold text-vp-text">{cap.label}</h4>
          <p className="mt-1 font-mono text-xs break-all text-vp-muted">{cap.key}</p>
        </div>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${RISK_STYLES[cap.risk]}`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${RISK_DOT[cap.risk] ?? "bg-vp-muted"}`}
          />
          {cap.risk} risk
        </span>
      </div>
      <p className="flex-1 text-xs leading-5 text-vp-muted">
        {summary}
        {example ? ` For example, ${example}.` : ""}
      </p>
      {highlighted ? (
        <p className="text-xs font-medium text-vp-electric">
          You followed a link to this permission. Nothing has been changed.
        </p>
      ) : null}
      <div>
        <SegmentedControl
          label={`Permission for ${cap.label}`}
          value={mode}
          options={availableModes(cap.key).map((value) => ({ value, label: MODE_LABELS[value] }))}
          disabled={disabled}
          onChange={onMode}
        />
        {canAlwaysAllow(cap.key) ? null : (
          <p className="mt-2 text-xs leading-5 text-vp-muted">
            “Allow” is not available. A push leaves this computer and may be hard to undo, so a
            person approves each one.
          </p>
        )}
      </div>
    </li>
  );
}
