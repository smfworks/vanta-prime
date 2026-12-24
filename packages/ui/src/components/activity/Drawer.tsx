import { useId, useRef, type ReactNode } from "react";
import { IconX } from "../icons.js";
import { keepTabInside, useModalDialog } from "../ui/useModalDialog.js";

/** A modal side panel. Escape, the close button and a click outside all close it. */
export function Drawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  useModalDialog(ref);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={keepTabInside}
      onCancel={(event) => {
        // A dialog opened on top of this one reports its own Escape.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="vp-scroll m-0 ml-auto h-dvh max-h-none w-[min(34rem,100vw)] max-w-none overflow-y-auto border-l border-vp-border bg-vp-surface text-vp-text backdrop:bg-vp-scrim/60"
    >
      <div className="sticky top-0 z-[1] flex items-start justify-between gap-3 border-b border-vp-border bg-vp-surface px-5 py-4">
        <h2 id={titleId} className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">
          {title}
        </h2>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="vp-button-ghost shrink-0 cursor-pointer rounded-md p-2"
        >
          <IconX />
        </button>
      </div>
      <div className="space-y-5 px-5 py-5 text-sm">{children}</div>
    </dialog>
  );
}

/** Label and value pairs. Long hashes and ids wrap. */
export function Facts({
  rows,
}: {
  rows: ReadonlyArray<{ label: string; value: ReactNode; mono?: boolean }>;
}) {
  return (
    <dl className="space-y-3">
      {rows.map((row) => (
        <div key={row.label}>
          <dt className="text-xs text-vp-muted">{row.label}</dt>
          <dd className={`[overflow-wrap:anywhere] ${row.mono ? "font-mono text-xs" : ""}`}>
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
