import { cloneElement, useId, useState, type ReactElement } from "react";

export function Tooltip({ label, children }: {
  label: string;
  children: ReactElement<{ "aria-describedby"?: string }>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex" onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)} onKeyDown={event => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
        }
      }}>
      {cloneElement(children, { "aria-describedby": [children.props["aria-describedby"], id].filter(Boolean).join(" ") })}
      <span hidden={!open} id={id} role="tooltip"
        className="absolute top-full left-0 z-50 w-max max-w-48 rounded-lg bg-vp-elevated px-3 py-2 text-xs text-vp-text shadow-vp-raised">
        {label}
      </span>
    </span>
  );
}
