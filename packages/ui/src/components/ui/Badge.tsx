import type { ReactNode } from "react";

/** Colour always accompanies a word; never use a badge as a bare dot. */
export type Tone = "neutral" | "active" | "success" | "attention" | "danger";

export const TONE_STYLES: Record<Tone, string> = {
  neutral: "border-vp-border bg-vp-elevated text-vp-muted",
  active: "border-vp-electric/40 bg-vp-electric/10 text-vp-electric",
  success: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  attention: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
  danger: "border-vp-block/40 bg-vp-block/10 text-vp-block",
};

export function Badge({
  tone = "neutral",
  title,
  children,
}: {
  tone?: Tone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${TONE_STYLES[tone]}`}
    >
      {children}
    </span>
  );
}
