import type { ReactNode } from "react";

export const RISK_STYLES: Record<string, string> = {
  low: "border-vp-verified/50 text-vp-verified",
  medium: "border-vp-warn/60 text-vp-warn",
  high: "border-vp-block/60 text-vp-block",
};

export const RISK_DOT: Record<string, string> = {
  low: "bg-vp-verified",
  medium: "bg-vp-warn",
  high: "bg-vp-block",
};

export function Backdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(0,210,255,0.11),transparent_42%),radial-gradient(ellipse_at_bottom_right,rgba(0,112,243,0.14),transparent_48%),linear-gradient(180deg,#050507_0%,#070a12_55%,#050507_100%)]" />
      <div className="vp-grid absolute inset-0" />
      <div className="absolute -left-48 -top-48 h-[34rem] w-[34rem] rounded-full bg-vp-electric/10 blur-3xl" />
      <div className="absolute -bottom-56 -right-48 h-[38rem] w-[38rem] rounded-full bg-vp-deep/15 blur-3xl" />
      <div className="vp-noise absolute inset-0 opacity-[0.06]" />
    </div>
  );
}

export function HeroOrb() {
  return (
    <div className="relative hidden h-[220px] w-[260px] shrink-0 items-center justify-center md:flex">
      <div className="vp-hero-halo absolute h-64 w-64 rounded-full" />
      <div className="vp-orbit vp-drift absolute h-56 w-56 rounded-full" />
      <div className="vp-orbit-strong absolute h-40 w-40 rounded-full" />
      <div className="vp-orb vp-float relative z-10 h-24 w-24 rounded-full" />
      <div className="vp-pedestal absolute bottom-3 h-8 w-44 rounded-full" />
      <div className="vp-glow-line absolute bottom-7 h-px w-32" />
      <span className="absolute right-5 top-2 font-mono text-[9px] uppercase tracking-[0.2em] text-vp-electric/80">
        Vanta Core
      </span>
      <span className="absolute bottom-2 left-2 font-mono text-[9px] uppercase tracking-[0.2em] text-vp-muted/70">
        Local Execution
      </span>
    </div>
  );
}

export function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "electric" | "verified" | "muted";
}) {
  const tones: Record<string, string> = {
    electric: "border-vp-electric/25 bg-vp-electric/[0.05] text-vp-electric",
    verified: "border-vp-verified/25 bg-vp-verified/[0.05] text-vp-verified",
    muted: "border-vp-border/80 bg-vp-void/40 text-vp-text",
  };
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${tones[tone]}`}>
      <div className="font-mono text-lg font-semibold tracking-tight">
        {value}
      </div>
      <div className="mt-0.5 text-[9px] uppercase tracking-[0.16em] text-vp-muted">
        {label}
      </div>
    </div>
  );
}

export function SectionTitle({
  icon,
  kicker,
  title,
  meta,
  tone = "electric",
}: {
  icon: ReactNode;
  kicker: string;
  title: string;
  meta?: string;
  tone?: "electric" | "warn";
}) {
  const accent =
    tone === "warn"
      ? "border-vp-warn/25 bg-vp-warn/[0.06] text-vp-warn"
      : "border-vp-electric/20 bg-vp-electric/[0.05] text-vp-electric";
  return (
    <div className="flex items-start gap-3">
      <span
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${accent}`}
      >
        {icon}
      </span>
      <div>
        <div
          className={`text-[9px] font-semibold uppercase tracking-[0.22em] ${
            tone === "warn" ? "text-vp-warn" : "text-vp-electric"
          }`}
        >
          {kicker}
        </div>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
          <h2 className="text-base font-semibold tracking-tight text-vp-text">
            {title}
          </h2>
          {meta && (
            <span className="font-mono text-[10px] text-vp-muted">{meta}</span>
          )}
        </div>
      </div>
    </div>
  );
}
