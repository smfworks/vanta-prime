import { IconSparkles } from "../icons.js";
import type { ReactNode } from "react";

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="bg-vp-surface [overflow-wrap:anywhere] flex flex-col items-center gap-2 rounded-[var(--vp-card-radius)] border border-dashed border-vp-border px-4 py-6 sm:px-6 sm:py-10 text-center">
      <IconSparkles className="size-6 text-vp-muted" />
      <p className="text-base font-semibold text-vp-text">{title}</p>
      {children ? <div className="max-w-md text-sm text-vp-muted">{children}</div> : null}
      {action}
    </div>
  );
}
