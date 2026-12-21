import type { ConsoleStatus } from "../types.js";
import { IconMenu, IconPower } from "./icons.js";

export function ConsoleHeader({
  status,
  regulatoryOn,
  onToggleRegulatory,
  onOpenWizard,
  onSignOut,
  onOpenNav,
}: {
  status: ConsoleStatus;
  regulatoryOn: boolean;
  onToggleRegulatory: () => void;
  onOpenWizard: () => void;
  onSignOut: () => void;
  onOpenNav: () => void;
}) {
  const online = status === "online";
  const statusLabel =
    status === "online"
      ? "gateway online"
      : status === "connecting"
        ? "connecting"
        : status === "offline"
          ? "gateway offline"
          : "idle";

  return (
    <header className="sticky top-0 z-30 border-b border-vp-border/70 bg-vp-void/80 backdrop-blur-2xl">
      <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            aria-label="Open navigation"
            onClick={onOpenNav}
            className="vp-button-ghost flex h-9 w-9 shrink-0 items-center justify-center rounded-xl lg:hidden"
          >
            <IconMenu />
          </button>
          <div className="vp-orb-sm h-8 w-8 shrink-0 rounded-full lg:hidden" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.26em] text-vp-muted">
                Vanta Prime
              </span>
              <span className="hidden rounded border border-vp-border bg-vp-void/50 px-1.5 py-0.5 font-mono text-[8px] text-vp-muted sm:inline">
                v0.1.0
              </span>
            </div>
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold tracking-tight sm:text-base">
                Operator Console
              </h1>
              <span className="hidden rounded-full border border-vp-electric/20 bg-vp-electric/[0.06] px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-electric/90 md:inline-flex">
                SMF Works · MIT
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] ${
              online
                ? "border-vp-verified/35 bg-vp-verified/[0.07] text-vp-verified"
                : status === "offline"
                  ? "border-vp-block/35 bg-vp-block/[0.08] text-vp-block"
                  : "border-vp-warn/35 bg-vp-warn/[0.07] text-vp-warn"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                online
                  ? "bg-vp-verified shadow-[0_0_10px_#00E5A0]"
                  : status === "offline"
                    ? "bg-vp-block shadow-[0_0_10px_#FF3366]"
                    : "bg-vp-warn vp-pulse"
              }`}
            />
            {statusLabel}
          </span>

          <button
            type="button"
            role="switch"
            aria-checked={regulatoryOn}
            onClick={onToggleRegulatory}
            className={`group inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-medium transition ${
              regulatoryOn
                ? "border-vp-verified/40 bg-vp-verified/[0.08] text-vp-verified"
                : "border-vp-border bg-vp-void/50 text-vp-muted hover:border-vp-electric/30 hover:text-vp-text"
            }`}
          >
            <span
              className={`relative inline-flex h-4 w-8 items-center rounded-full border transition-colors ${
                regulatoryOn
                  ? "border-vp-verified/70 bg-vp-verified/20"
                  : "border-vp-border bg-vp-void"
              }`}
            >
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full transition-all ${
                  regulatoryOn
                    ? "translate-x-[18px] bg-vp-verified shadow-[0_0_8px_#00E5A0]"
                    : "translate-x-[3px] bg-vp-muted/70"
                }`}
              />
            </span>
            <span className="font-mono uppercase tracking-[0.12em]">
              Regulatory {regulatoryOn ? "on" : "off"}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenWizard}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[10px] font-medium"
          >
            Setup Wizard
          </button>

          <button
            type="button"
            aria-label="Sign out"
            onClick={onSignOut}
            className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[10px] font-medium"
          >
            <IconPower className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );
}
