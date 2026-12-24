import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { ConnectionSnapshot } from "../connectionState.js";
import { isModalOpen } from "../commands.js";
import { areaById, viewBadge, viewById, type NavCounts } from "../consoleNav.js";
import { formatRoute, type Route } from "../router.js";
import type { ApprovalRecord } from "../types.js";
import { ApprovalBanner } from "./ApprovalBanner.js";
import { ConsoleHeader, PAGE_TITLE_ID } from "./ConsoleHeader.js";
import { BotRail } from "./bots/BotRail.js";
import { BottomBar, LeftRail } from "./LeftRail.js";
import { viewIcon } from "./navIcons.js";
import { Badge, Button } from "./primitives.js";
import { nextTabIndex } from "./ui/Tabs.js";

/** These are links, so arrow keys only move focus and Enter opens the view. */
function moveAlongLinks(event: KeyboardEvent<HTMLElement>): void {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const links = [...event.currentTarget.querySelectorAll<HTMLElement>("a")];
  const next = nextTabIndex(
    event.key,
    links.indexOf(document.activeElement as HTMLElement),
    links.length
  );
  if (next === null) return;
  event.preventDefault();
  links[next]?.focus();
}

/** Moves focus to the page title after a route change, but not on the first page. */
function useTitleFocus(route: Route): void {
  const page = JSON.stringify(route.workspace) + `${route.area}/${route.view}`;
  const shown = useRef(page);
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    // A link to one permission focuses that control instead.
    if (route.capability || isModalOpen(document)) return;
    document.getElementById(PAGE_TITLE_ID)?.focus({ preventScroll: true });
  }, [page, route.capability]);
}

function ReconnectingBar({
  gateway,
  connection,
  onRetry,
}: {
  gateway: string;
  connection: ConnectionSnapshot;
  onRetry: () => void;
}) {
  return (
    <div
      role="status"
      id="reconnecting-bar"
      className="border-b border-vp-warn/40 bg-vp-warn/10 px-4 py-2 sm:px-6"
    >
      <div className="mx-auto flex max-w-[1352px] flex-wrap items-center justify-between gap-2 text-sm">
        <p className="min-w-0 break-words">
          <span className="font-semibold text-vp-warn">Connection lost.</span> Reconnecting to{" "}
          <span className="font-mono text-xs">{gateway}</span>
          {connection.attempt > 0 ? ` (attempt ${connection.attempt + 1})` : ""}. What you see may
          be out of date.
        </p>
        <Button size="sm" onClick={onRetry}>
          Retry now
        </Button>
      </div>
    </div>
  );
}

export function AppShell({
  route,
  sessionId,
  counts,
  connection,
  gateway,
  version,
  modifier,
  integrityBanner,
  approvals,
  regulatoryOn,
  regulatoryReady,
  onToggleRegulatory,
  onOpenWizard,
  onOpenPalette,
  onOpenHelp,
  onSignOut,
  onRetryConnection,
  children,
}: {
  route: Route;
  sessionId: string;
  counts: NavCounts;
  connection: ConnectionSnapshot;
  gateway: string;
  version: string;
  /** "Ctrl" or "⌘", depending on the keyboard. */
  modifier: string;
  integrityBanner: ReactNode;
  approvals: ApprovalRecord[];
  regulatoryOn: boolean;
  regulatoryReady: boolean;
  onToggleRegulatory: () => void;
  onOpenWizard: () => void;
  onOpenPalette: () => void;
  onOpenHelp: () => void;
  onSignOut: () => void;
  onRetryConnection: () => void;
  children: ReactNode;
}) {
  const area = areaById(route.area)!;
  useTitleFocus(route);
  // Chat and Approvals show the full approval card, so they skip the banner.
  const showsApprovalCard =
    (!route.workspace && route.area === "chat") || route.view === "approvals";

  return (
    <div
      className={`flex bg-vp-void text-vp-text ${route.area === "chat" ? "h-full overflow-hidden" : "min-h-full"}`}
    >
      <a
        href="#workspace"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-vp-elevated focus:p-3"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("workspace")?.focus();
        }}
      >
        Skip to workspace
      </a>
      {/* Always mounted, because screen readers only announce changes to a known region. */}
      <p role="status" className="sr-only">
        {counts.approvals > 0
          ? `${counts.approvals} approval${counts.approvals === 1 ? "" : "s"} waiting`
          : ""}
      </p>
      <BotRail />
      {!route.workspace && (
        <LeftRail
          active={route.area}
          sessionId={sessionId}
          counts={counts}
          version={version}
          onOpenHelp={onOpenHelp}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col pb-[calc(4rem+env(safe-area-inset-bottom))] lg:pb-0">
        <div
          className={`sticky top-0 z-30 ${route.area === "chat" ? "flex max-h-[35%] shrink-0 flex-col [&>div]:overflow-auto [&>header]:shrink-0" : ""}`}
        >
          {integrityBanner}
          <ConsoleHeader
            title={
              route.workspace?.kind === "fleet"
                ? "Fleet"
                : route.workspace
                  ? "Workspace"
                  : area.label
            }
            view={area.views.length > 1 ? (viewById(area.id, route.view)?.label ?? null) : null}
            modifier={modifier}
            phase={connection.phase}
            regulatoryOn={regulatoryOn}
            regulatoryReady={regulatoryReady}
            onToggleRegulatory={onToggleRegulatory}
            onOpenWizard={onOpenWizard}
            onOpenPalette={onOpenPalette}
            onSignOut={onSignOut}
          />
          {/* Opaque backing, so content never shows through the tinted bars. */}
          <div className="bg-vp-void">
            {connection.phase === "reconnecting" ? (
              <ReconnectingBar
                gateway={gateway}
                connection={connection}
                onRetry={onRetryConnection}
              />
            ) : null}
            {showsApprovalCard ? null : <ApprovalBanner approvals={approvals} />}
          </div>
        </div>

        {area.views.length > 1 ? (
          <nav
            aria-label={`${area.label} views`}
            onKeyDown={moveAlongLinks}
            className="border-b border-vp-border px-4 sm:px-6"
          >
            <div className="vp-scroll mx-auto flex max-w-[1352px] gap-1 overflow-x-auto py-2">
              {area.views.map((view) => {
                const selected = view.id === route.view;
                const badge = viewBadge(view.id, counts);
                return (
                  <a
                    key={view.id}
                    href={formatRoute({ area: area.id, view: view.id })}
                    aria-current={selected ? "page" : undefined}
                    data-view-link={view.id}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium ${
                      selected ? "bg-vp-fill text-vp-text" : "text-vp-muted hover:text-vp-text"
                    }`}
                  >
                    {viewIcon(view.id)}
                    {view.label}
                    {badge ? (
                      <Badge tone={badge.tone} title={badge.label} icon={null}>
                        <span aria-hidden="true">{badge.count}</span>
                        <span className="sr-only">{badge.label}</span>
                      </Badge>
                    ) : null}
                  </a>
                );
              })}
            </div>
          </nav>
        ) : null}

        <main
          id="workspace"
          tabIndex={-1}
          data-route={
            route.workspace?.kind === "fleet"
              ? "fleet"
              : route.workspace?.kind === "bot"
                ? "bots/" + route.workspace.tab
                : `${route.area}/${route.view}`
          }
          className={`mx-auto w-full min-w-0 max-w-[1400px] flex-1 px-2 sm:px-6 ${
            route.area === "chat"
              ? "flex min-h-0 flex-col gap-2 overflow-auto py-2 sm:py-4"
              : "space-y-5 overflow-x-auto py-5"
          }`}
        >
          {children}
        </main>
      </div>
      <BottomBar
        active={route.workspace ? undefined : route.area}
        sessionId={sessionId}
        counts={counts}
      />
    </div>
  );
}
