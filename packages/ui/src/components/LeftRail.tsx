import type { ReactNode } from "react";
import { CONSOLE_SECTIONS, type ConsoleSectionId } from "../consoleNav.js";
import type { ConsoleStatus } from "../types.js";
import {
  IconCalendar,
  IconDatabase,
  IconFolder,
  IconLock,
  IconNodes,
  IconPlug,
  IconShield,
  IconSparkles,
  IconTerminal,
  IconX,
  IconBolt,
  IconBranch,
  IconServer,
  IconSend,
  IconKey,
} from "./icons.js";

function sectionIcon(id: ConsoleSectionId): ReactNode {
  switch (id) {
    case "stream":
      return <IconTerminal />;
    case "sessions":
      return <IconFolder />;
    case "capabilities":
      return <IconShield />;
    case "sources":
      return <IconDatabase />;
    case "skills":
      return <IconSparkles />;
    case "plugins":
      return <IconPlug />;
    case "snapshots":
      return <IconFolder />;
    case "scheduler":
      return <IconCalendar />;
    case "subagents":
      return <IconNodes />;
    case "improve":
      return <IconBolt />;
    case "workflows":
      return <IconBranch />;
    case "providers":
      return <IconServer />;
    case "channels":
      return <IconSend />;
    case "history":
      return <IconCalendar />;
    case "agents":
      return <IconNodes />;
    case "indexes":
      return <IconKey />;
    case "observe":
      return <IconBolt />;
    case "audit":
      return <IconLock />;
    default: {
      const exhaustive: never = id;
      return exhaustive;
    }
  }
}

function badgeFor(
  id: string,
  badges: { approvals: number; capabilities: number; sessions: number }
): number | null {
  if (id === "capabilities" && badges.capabilities > 0) return badges.capabilities;
  if (id === "sessions" && badges.sessions > 0) return badges.sessions;
  if (id === "stream" && badges.approvals > 0) return badges.approvals;
  return null;
}

function RailLinks({
  active,
  badges,
  onNavigate,
}: {
  active: string;
  badges: { approvals: number; capabilities: number; sessions: number };
  onNavigate: (id: string) => void;
}) {
  return (
    <nav className="flex flex-col gap-1" aria-label="Console sections">
      {CONSOLE_SECTIONS.map((section) => {
        const selected = active === section.id;
        const badge = badgeFor(section.id, badges);
        return (
          <a
            key={section.id}
            href={section.href}
            aria-label={section.label}
            aria-current={selected ? "page" : undefined}
            data-rail-section={section.id}
            onClick={() => onNavigate(section.id)}
            className={`flex min-h-10 items-center gap-3 rounded-xl px-3 py-2 text-sm transition ${
              selected
                ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric shadow-[0_0_24px_rgba(0,210,255,0.18)]"
                : "vp-button-ghost"
            }`}
          >
            <span className="flex h-5 w-5 shrink-0 items-center justify-center">
              {sectionIcon(section.id)}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">{section.label}</span>
            {badge !== null && (
              <span className="rounded-full border border-vp-warn/40 bg-vp-warn/10 px-1.5 py-0.5 font-mono text-[9px] text-vp-warn">
                {badge}
              </span>
            )}
          </a>
        );
      })}
    </nav>
  );
}

export function LeftRail({
  active,
  status,
  badges,
  mobileOpen,
  onNavigate,
  onCloseMobile,
}: {
  active: string;
  status: ConsoleStatus;
  badges: { approvals: number; capabilities: number; sessions: number };
  mobileOpen: boolean;
  onNavigate: (id: string) => void;
  onCloseMobile: () => void;
}) {
  const online = status === "online";
  const statusDot = (
    <span
      className={`h-2 w-2 rounded-full ${
        online
          ? "bg-vp-verified shadow-[0_0_12px_#00E5A0]"
          : status === "offline"
            ? "bg-vp-block shadow-[0_0_12px_#FF3366]"
            : "bg-vp-warn vp-pulse"
      }`}
    />
  );

  return (
    <>
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col justify-between border-r border-vp-border/70 bg-vp-surface/45 px-3 py-5 backdrop-blur-2xl lg:flex">
        <div className="flex flex-col gap-6">
          <div className="flex items-center gap-3 px-2">
            <div className="vp-orb-sm h-9 w-9 rounded-full" />
            <div>
              <div className="font-mono text-[9px] font-semibold tracking-[0.28em] text-vp-muted">
                VP
              </div>
              <div className="text-xs font-semibold text-vp-text">Operator</div>
            </div>
          </div>
          <RailLinks active={active} badges={badges} onNavigate={onNavigate} />
        </div>
        <div className="flex items-center gap-2 px-2">
          {statusDot}
          <span className="font-mono text-[8px] uppercase tracking-[0.18em] text-vp-muted/70">
            v0.1.0
          </span>
        </div>
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-vp-void/70"
            onClick={onCloseMobile}
          />
          <aside
            role="dialog"
            aria-label="Console navigation"
            className="relative z-10 flex h-full w-[min(18rem,88vw)] flex-col justify-between border-r border-vp-border/70 bg-vp-surface px-3 py-5 shadow-2xl"
          >
            <div className="flex flex-col gap-6">
              <div className="flex items-center justify-between gap-3 px-2">
                <div className="flex items-center gap-3">
                  <div className="vp-orb-sm h-9 w-9 rounded-full" />
                  <div className="text-xs font-semibold text-vp-text">Operator</div>
                </div>
                <button
                  type="button"
                  aria-label="Close navigation"
                  onClick={onCloseMobile}
                  className="vp-button-ghost flex h-8 w-8 items-center justify-center rounded-lg"
                >
                  <IconX className="h-4 w-4" />
                </button>
              </div>
              <RailLinks
                active={active}
                badges={badges}
                onNavigate={(id) => {
                  onNavigate(id);
                  onCloseMobile();
                }}
              />
            </div>
            <div className="flex items-center gap-2 px-2">
              {statusDot}
              <span className="font-mono text-[8px] uppercase tracking-[0.18em] text-vp-muted/70">
                v0.1.0
              </span>
            </div>
          </aside>
        </div>
      ) : null}
    </>
  );
}
