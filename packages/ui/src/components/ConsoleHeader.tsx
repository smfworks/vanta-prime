import type { ConnectionPhase } from "../connectionState.js";
import { IconPower } from "./icons.js";
import { Badge, type Tone } from "./primitives.js";

const STATUS: Record<ConnectionPhase, { label: string; tone: Tone }> = {
  idle: { label: "Not connected", tone: "neutral" },
  connecting: { label: "Connecting", tone: "attention" },
  online: { label: "Connected", tone: "success" },
  reconnecting: { label: "Reconnecting", tone: "attention" },
  offline: { label: "Offline", tone: "danger" },
};

export function ConnectionBadge({ phase }: { phase: ConnectionPhase }) {
  const { label, tone } = STATUS[phase];
  return (
    <span role="status" data-connection={phase}>
      <Badge tone={tone}>
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full bg-current ${
            phase === "connecting" || phase === "reconnecting" ? "vp-pulse" : ""
          }`}
        />
        {label}
      </Badge>
    </span>
  );
}

export function ConsoleHeader({
  title,
  phase,
  regulatoryOn,
  regulatoryReady,
  onToggleRegulatory,
  onOpenWizard,
  onSignOut,
}: {
  title: string;
  phase: ConnectionPhase;
  regulatoryOn: boolean;
  /** False until settings load, so the switch never shows a guessed value. */
  regulatoryReady: boolean;
  onToggleRegulatory: () => void;
  onOpenWizard: () => void;
  onSignOut: () => void;
}) {
  return (
    <header className="border-b border-vp-border bg-vp-surface">
      <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="text-lg font-semibold text-vp-text sm:text-2xl">{title}</h1>
          <ConnectionBadge phase={phase} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={regulatoryOn}
            aria-label="Regulatory mode"
            title="Answer only from validated sources, with strict citations"
            disabled={!regulatoryReady}
            onClick={onToggleRegulatory}
            className={`inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium disabled:cursor-not-allowed ${
              regulatoryOn
                ? "border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                : "border-vp-border text-vp-muted hover:text-vp-text"
            }`}
          >
            <span className="hidden sm:inline">Regulatory mode</span>
            <span className="sm:hidden">Reg.</span>
            <span>{regulatoryReady ? (regulatoryOn ? "on" : "off") : "…"}</span>
          </button>
          <button
            type="button"
            onClick={onOpenWizard}
            className="vp-button-ghost hidden cursor-pointer rounded-md px-2.5 py-1.5 text-xs font-medium md:inline-flex"
          >
            Setup wizard
          </button>
          <button
            type="button"
            aria-label="Sign out"
            onClick={onSignOut}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium"
          >
            <IconPower className="h-4 w-4" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );
}
