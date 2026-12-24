import type { ReactNode } from "react";
import { IconAlert, IconCheck, IconX } from "../icons.js";

/** Colour always accompanies a word; never use a badge as a bare dot. */
export type Tone = "neutral" | "active" | "success" | "attention" | "danger";

export const TONE_STYLES: Record<Tone, string> = {
  neutral: "border-vp-border bg-vp-fill text-vp-muted",
  active: "border-vp-electric/40 bg-vp-electric/10 text-vp-electric",
  success: "border-vp-verified/40 bg-vp-verified/10 text-vp-verified",
  attention: "border-vp-warn/40 bg-vp-warn/10 text-vp-warn",
  danger: "border-vp-block/40 bg-vp-block/10 text-vp-block",
};

/** A second cue besides colour, for the tones that carry a judgement. */
const TONE_ICONS: Partial<Record<Tone, ReactNode>> = {
  success: <IconCheck className="h-3 w-3 shrink-0" />,
  attention: <IconAlert className="h-3 w-3 shrink-0" />,
  danger: <IconX className="h-3 w-3 shrink-0" />,
};

export function Badge({
  tone = "neutral",
  title,
  icon = TONE_ICONS[tone],
  children,
}: {
  tone?: Tone;
  title?: string;
  /** Pass null when the badge already contains its own mark. */
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-md tabular-nums wrap-anywhere border px-2 py-0.5 text-xs font-medium ${TONE_STYLES[tone]}`}
    >
      {icon}
      {children}
    </span>
  );
}
