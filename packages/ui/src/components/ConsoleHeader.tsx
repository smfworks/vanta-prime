import type { ConnectionPhase } from "../connectionState.js";
import { IconPower } from "./icons.js";
import { Badge, type Tone } from "./primitives.js";
import { Switch } from "./ui/Switch.js";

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
          <Switch
            label="Regulatory mode"
            shortLabel="Reg."
            title="Answer only from validated sources, with strict citations"
            checked={regulatoryReady ? regulatoryOn : undefined}
            onChange={onToggleRegulatory}
          />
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
