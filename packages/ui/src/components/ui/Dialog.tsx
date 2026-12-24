import { useId, useRef, type ReactNode } from "react";
import { keepTabInside, useModalDialog } from "./useModalDialog.js";

/** Modal built on <dialog>. It traps focus, closes with Escape and returns focus. */
export function Dialog({
  title,
  size = "sm",
  onClose,
  children,
}: {
  title: string;
  size?: "sm" | "lg";
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  useModalDialog(ref);

  return (
    <dialog
      role="dialog"
      aria-modal="true"
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={keepTabInside}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // Browsers may force a modal shut on repeated Escape.
        if (!ref.current?.open) onClose();
      }}
      className={`vp-scroll m-auto max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere] rounded-[var(--vp-dialog-radius)] border border-vp-border bg-vp-elevated p-4 sm:p-6 text-vp-text shadow-vp-raised backdrop:bg-vp-scrim/60 ${
        size === "lg"
          ? "w-[min(44rem,calc(100vw-2rem))] max-w-none"
          : "w-[min(28rem,calc(100vw-2rem))]"
      }`}
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </dialog>
  );
}
