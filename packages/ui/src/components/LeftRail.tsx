import { useBots } from "./bots/BotPlatformProvider.js";
import { CONSOLE_AREAS, areaBadge, type AreaId, type NavCounts } from "../consoleNav.js";
import { areaHref } from "../router.js";
import { IconKeyboard } from "./icons.js";
import { areaIcon } from "./navIcons.js";
import { Badge } from "./primitives.js";
import { ThemeSelector } from "./ThemeSelector.js";
import { Kbd } from "./ui/Kbd.js";

interface AreaNavProps {
  active: AreaId;
  sessionId: string;
  counts: NavCounts;
}

export function LeftRail({
  active,
  sessionId,
  counts,
  version,
  onOpenHelp,
}: AreaNavProps & { version: string; onOpenHelp: () => void }) {
  return (
    <aside
      aria-label="Operator console"
      className="vp-scroll sticky top-0 hidden h-screen w-52 shrink-0 flex-col justify-between gap-6 overflow-y-auto border-r border-vp-border bg-vp-navigation px-3 py-4 lg:flex"
    >
      <div className="flex flex-col gap-6">
        <div className="flex items-center gap-2.5 px-2">
          <div aria-hidden="true" className="vp-mark h-7 w-7 rounded-full" />
          <span className="text-sm font-semibold text-vp-text">Vanta Prime</span>
        </div>
        {useBots() && (
          <a href="#/fleet" className="px-2 text-sm">
            Fleet · Installation
          </a>
        )}
        <nav aria-label="Console areas" className="flex flex-col gap-1">
          {CONSOLE_AREAS.map((area) => {
            const selected = active === area.id;
            const badge = areaBadge(area.id, counts);
            return (
              <a
                key={area.id}
                href={areaHref(area.id, sessionId)}
                aria-current={selected ? "page" : undefined}
                data-area-link={area.id}
                className={`flex min-h-10 items-center gap-3 rounded-[var(--vp-control-radius)] px-3 text-sm font-medium ${
                  selected
                    ? "bg-vp-electric/10 text-vp-electric"
                    : "text-vp-muted hover:bg-vp-fill hover:text-vp-text"
                }`}
              >
                {areaIcon(area.id)}
                <span className="flex-1">{area.label}</span>
                {badge ? (
                  <Badge tone={badge.tone} title={badge.label} icon={null}>
                    <span aria-hidden="true">{badge.count}</span>
                    <span className="sr-only">{badge.label}</span>
                  </Badge>
                ) : null}
              </a>
            );
          })}
        </nav>
      </div>
      <div className="space-y-3">
        <ThemeSelector />
        <button
          type="button"
          aria-label="Keyboard shortcuts"
          aria-keyshortcuts="?"
          onClick={onOpenHelp}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-xs font-medium text-vp-muted hover:bg-vp-fill hover:text-vp-text"
        >
          <IconKeyboard className="h-4 w-4" />
          <span className="flex-1 text-left">Shortcuts</span>
          <span aria-hidden="true">
            <Kbd>?</Kbd>
          </span>
        </button>
        <p className="px-2 text-xs text-vp-muted">{version || "Version unavailable"}</p>
      </div>
    </aside>
  );
}

/** Mobile navigation. Only counts that need action are shown here. */
export function BottomBar({
  active,
  sessionId,
  counts,
}: Omit<AreaNavProps, "active"> & { active?: AreaId }) {
  return (
    <nav
      aria-label="Console areas"
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-vp-border bg-vp-navigation pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      {CONSOLE_AREAS.map((area) => {
        const selected = active === area.id;
        const badge = areaBadge(area.id, counts);
        return (
          <a
            key={area.id}
            href={areaHref(area.id, sessionId)}
            aria-current={selected ? "page" : undefined}
            data-area-link={area.id}
            className={`relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 wrap-anywhere text-center text-xs font-medium ${
              selected ? "text-vp-electric" : "text-vp-muted"
            }`}
          >
            {areaIcon(area.id)}
            {area.label}
            {badge?.tone === "attention" ? (
              <span className="absolute right-[18%] top-1 rounded-full bg-vp-warn px-1.5 text-xs font-semibold text-vp-void">
                <span aria-hidden="true">{badge.count}</span>
                <span className="sr-only">{badge.label}</span>
              </span>
            ) : null}
          </a>
        );
      })}
    </nav>
  );
}
