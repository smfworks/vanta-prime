import type { ConnectionPhase } from "../connectionState.js";
import { IconPower, IconSearch } from "./icons.js";
import { Badge, type Tone } from "./primitives.js";
import { Tooltip } from "./ui/Tooltip.js";
import { Kbd } from "./ui/Kbd.js";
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
      <Badge tone={tone} icon={null}>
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

/** Route changes move focus here, so screen readers announce the new page. */
import { BotChip } from "./bots/BotSwitcher.js";
export const PAGE_TITLE_ID = "page-title";

export function ConsoleHeader({
  title,
  view,
  modifier,
  phase,
  regulatoryOn,
  regulatoryReady,
  onToggleRegulatory,
  onOpenWizard,
  onOpenPalette,
  onSignOut,
}: {
  title: string;
  /** The open view, spoken after the title when it says something new. */
  view: string | null;
  modifier: string;
  phase: ConnectionPhase;
  regulatoryOn: boolean;
  /** False until settings load, so the switch never shows a guessed value. */
  regulatoryReady: boolean;
  onToggleRegulatory: () => void;
  onOpenWizard: () => void;
  onOpenPalette: () => void;
  onSignOut: () => void;
}) {
  return (
    <header className="border-b border-vp-border bg-vp-surface">
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <h1
            id={PAGE_TITLE_ID}
            tabIndex={-1}
            className="vp-focus-quiet text-lg font-semibold text-vp-text sm:text-[22px] sm:leading-7"
          >
            {title}
            {view ? <span className="sr-only">: {view}</span> : null}
          </h1>
          <BotChip />
          <ConnectionBadge phase={phase} />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Tooltip label={modifier === "⌘" ? "⌘K" : "Ctrl+K"}>
            <button
              type="button"
              aria-keyshortcuts="Control+K Meta+K"
              onClick={onOpenPalette}
              className="vp-button-ghost inline-flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium"
            >
              <IconSearch className="h-4 w-4" />
              <span className="sr-only xl:not-sr-only">Search</span>
              <span className="sr-only">commands</span>
              <span aria-hidden="true" className="hidden lg:inline">
                <Kbd>{modifier === "⌘" ? "⌘K" : `${modifier}+K`}</Kbd>
              </span>
            </button>
          </Tooltip>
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
            // Small screens sign out from Settings, under Connection.
            className="vp-button-ghost hidden cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium sm:inline-flex"
          >
            <IconPower className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
