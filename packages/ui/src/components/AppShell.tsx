import type { ReactNode } from "react";
import type { ConnectionSnapshot } from "../connectionState.js";
import { areaById, viewBadge, type NavCounts } from "../consoleNav.js";
import { formatRoute, type Route } from "../router.js";
import type { ApprovalRecord, IntegrityLockdownShape } from "../types.js";
import { ConsoleHeader } from "./ConsoleHeader.js";
import { IntegrityBanner } from "./IntegrityBanner.js";
import { IconAlert } from "./icons.js";
import { BottomBar, LeftRail } from "./LeftRail.js";
import { viewIcon } from "./navIcons.js";
import { Badge, Button } from "./primitives.js";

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

function ApprovalStrip({ approvals }: { approvals: ApprovalRecord[] }) {
  const count = approvals.length;
  return (
    <div
      role="status"
      id="approval-strip"
      className="border-b border-vp-warn/40 bg-vp-warn/10 px-4 py-2 sm:px-6"
    >
      <div className="mx-auto flex max-w-[1352px] items-center justify-between gap-3 text-sm">
        <p className="flex min-w-0 items-center gap-2">
          <IconAlert className="h-4 w-4 shrink-0 text-vp-warn" />
          <span className="shrink-0 font-semibold text-vp-warn">
            {count} approval{count === 1 ? "" : "s"} waiting
          </span>
          <span className="truncate text-vp-muted">{approvals[0]!.summary}</span>
        </p>
        <a
          href="#/activity/approvals"
          className="vp-button-ghost shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium"
        >
          Review
        </a>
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
  lockdown,
  approvals,
  regulatoryOn,
  regulatoryReady,
  onToggleRegulatory,
  onOpenWizard,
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
  lockdown: IntegrityLockdownShape;
  approvals: ApprovalRecord[];
  regulatoryOn: boolean;
  regulatoryReady: boolean;
  onToggleRegulatory: () => void;
  onOpenWizard: () => void;
  onSignOut: () => void;
  onRetryConnection: () => void;
  children: ReactNode;
}) {
  const area = areaById(route.area)!;
  // Chat and Approvals show the full approval card, so they skip the strip.
  const showsApprovalCard = route.area === "chat" || route.view === "approvals";

  return (
    <div className="flex min-h-dvh bg-vp-void text-vp-text">
      <LeftRail active={route.area} sessionId={sessionId} counts={counts} version={version} />
      <div className="flex min-w-0 flex-1 flex-col pb-16 lg:pb-0">
        <div className="sticky top-0 z-30">
          <IntegrityBanner lockdown={lockdown} />
          <ConsoleHeader
            title={area.label}
            phase={connection.phase}
            regulatoryOn={regulatoryOn}
            regulatoryReady={regulatoryReady}
            onToggleRegulatory={onToggleRegulatory}
            onOpenWizard={onOpenWizard}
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
            {approvals.length > 0 && !showsApprovalCard ? (
              <ApprovalStrip approvals={approvals} />
            ) : null}
          </div>
        </div>

        {area.views.length > 1 ? (
          <nav
            aria-label={`${area.label} views`}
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
                      selected
                        ? "bg-vp-elevated text-vp-text"
                        : "text-vp-muted hover:text-vp-text"
                    }`}
                  >
                    {viewIcon(view.id)}
                    {view.label}
                    {badge ? (
                      <Badge tone={badge.tone} title={badge.label}>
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
          data-route={`${route.area}/${route.view}`}
          className="mx-auto w-full max-w-[1400px] flex-1 space-y-5 px-4 py-5 sm:px-6"
        >
          {children}
        </main>
      </div>
      <BottomBar active={route.area} sessionId={sessionId} counts={counts} />
    </div>
  );
}
