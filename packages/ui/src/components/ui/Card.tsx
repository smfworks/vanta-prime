import { Surface } from "./Surface.js";
import type { ReactNode } from "react";

export function Card({
  id,
  title,
  description,
  actions,
  children,
}: {
  id?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Surface as="section" id={id}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-vp-border px-4 py-4 sm:px-5">
        <div>
          <h2 className="text-lg font-semibold text-vp-text">{title}</h2>
          {description ? <p className="text-sm text-vp-muted">{description}</p> : null}
        </div>
        {actions}
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </Surface>
  );
}
