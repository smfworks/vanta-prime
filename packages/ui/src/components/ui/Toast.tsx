import { useCallback, useEffect, useRef, useState } from "react";
import { IconAlert, IconCheck, IconX } from "../icons.js";

export type ToastKind = "success" | "error";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
}

const MAX_TOASTS = 4;
const SUCCESS_MS = 6_000;

/** Successes clear themselves. Errors stay until dismissed or displaced. */
export function useToasts(): {
  toasts: ToastItem[];
  notify: (kind: ToastKind, text: string) => void;
  dismiss: (id: number) => void;
} {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (kind: ToastKind, text: string) => {
      const id = nextId.current++;
      setToasts((prev) =>
        [
          ...prev.filter((toast) => toast.kind !== kind || toast.text !== text),
          { id, kind, text },
        ].slice(-MAX_TOASTS)
      );
      if (kind === "success") {
        const timer = setTimeout(() => {
          timers.current.delete(timer);
          dismiss(id);
        }, SUCCESS_MS);
        timers.current.add(timer);
      }
    },
    [dismiss]
  );

  useEffect(() => {
    const active = timers.current;
    return () => active.forEach((timer) => clearTimeout(timer));
  }, []);

  return { toasts, notify, dismiss };
}

export function ToastRegion({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  return (
    <section
      aria-label="Notifications"
      className="pointer-events-none fixed top-16 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 lg:top-auto lg:bottom-4"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.kind === "error" ? "alert" : "status"}
          data-toast={toast.kind}
          className={`pointer-events-auto flex items-start gap-3 rounded-[10px] border bg-vp-elevated px-4 py-3 text-sm shadow-vp-raised ${
            toast.kind === "error" ? "border-vp-block/50" : "border-vp-border"
          }`}
        >
          <span
            className={`mt-0.5 ${toast.kind === "error" ? "text-vp-block" : "text-vp-verified"}`}
          >
            {toast.kind === "error" ? <IconAlert /> : <IconCheck />}
          </span>
          <p className="max-h-40 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words">
            {toast.text}
          </p>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => onDismiss(toast.id)}
            className="cursor-pointer rounded p-0.5 text-vp-muted hover:text-vp-text"
          >
            <IconX />
          </button>
        </div>
      ))}
    </section>
  );
}
