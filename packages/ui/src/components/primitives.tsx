import type { ReactNode } from "react";

export { Badge, TONE_STYLES, type Tone } from "./ui/Badge.js";
export { Button } from "./ui/Button.js";
export { Card } from "./ui/Card.js";
export { ConfirmDialog, type ConfirmRequest } from "./ui/ConfirmDialog.js";
export { Dialog } from "./ui/Dialog.js";
export { EmptyState } from "./ui/EmptyState.js";
export { ErrorState } from "./ui/ErrorState.js";
export { TextArea, TextField } from "./ui/Field.js";
export { listItemClass } from "./ui/listItem.js";
export { Select } from "./ui/Select.js";
export { Skeleton } from "./ui/Skeleton.js";
export { StatusBadge, type StatusTone } from "./ui/StatusBadge.js";
export { Switch } from "./ui/Switch.js";
export { Tabs } from "./ui/Tabs.js";
export { Timestamp } from "./ui/Timestamp.js";
export { ToastRegion, useToasts, type ToastItem, type ToastKind } from "./ui/Toast.js";

/** Low risk is neutral: green is reserved for something checked and passed. */
export const RISK_STYLES: Record<string, string> = {
  low: "border-vp-border text-vp-muted",
  medium: "border-vp-warn/60 text-vp-warn",
  high: "border-vp-block/60 text-vp-block",
};

export const RISK_DOT: Record<string, string> = {
  low: "bg-vp-muted",
  medium: "bg-vp-warn",
  high: "bg-vp-block",
};

export function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "electric" | "verified" | "muted";
}) {
  const tones = {
    electric: "text-vp-electric",
    verified: "text-vp-verified",
    muted: "text-vp-text",
  };
  return (
    <div className="rounded-[10px] border border-vp-border px-3 py-2.5">
      <div className={`text-lg font-semibold tabular-nums ${tones[tone]}`}>{value}</div>
      <div className="text-xs text-vp-muted">{label}</div>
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
  /** One short line of supporting text, shown under the title. */
  kicker: string;
  title: string;
  meta?: string;
  tone?: "electric" | "warn";
}) {
  return (
    <div className="flex items-start gap-3">
      <span className={`mt-1 shrink-0 ${tone === "warn" ? "text-vp-warn" : "text-vp-muted"}`}>
        {icon}
      </span>
      <div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-lg font-semibold text-vp-text">{title}</h2>
          {meta && <span className="text-xs text-vp-muted">{meta}</span>}
        </div>
        <p className="text-xs text-vp-muted">{kicker}</p>
      </div>
    </div>
  );
}
export { Avatar } from "./ui/Avatar.js";
export { ProgressRing } from "./ui/ProgressRing.js";
export { Surface } from "./ui/Surface.js";
export { Tooltip } from "./ui/Tooltip.js";
