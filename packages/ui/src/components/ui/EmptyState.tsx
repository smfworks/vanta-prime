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
    <div className="flex flex-col items-center gap-2 rounded-[10px] border border-dashed border-vp-border px-6 py-10 text-center">
      <p className="text-base font-semibold text-vp-text">{title}</p>
      {children ? <div className="max-w-md text-sm text-vp-muted">{children}</div> : null}
      {action}
    </div>
  );
}
