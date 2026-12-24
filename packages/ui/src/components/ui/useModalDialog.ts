import { useLayoutEffect, type KeyboardEvent, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Opens a <dialog> as a modal while the component is mounted, and returns
 * focus to the control that had it before. The page behind it is inert.
 */
export function useModalDialog(ref: RefObject<HTMLDialogElement | null>): void {
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    if (!dialog.open) dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [ref]);
}

/** Wraps Tab at both ends, so focus does not leave for the browser's own controls. */
export function keepTabInside(event: KeyboardEvent<HTMLDialogElement>): void {
  const dialog = event.currentTarget;
  if (event.key !== "Tab" || !(event.target instanceof Element)) return;
  // A dialog opened on top of this one manages its own focus.
  if (event.target.closest("dialog") !== dialog) return;
  const stops = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (node) => node.tabIndex >= 0 && !node.closest("[inert]") && node.getClientRects().length > 0
  );
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  const next =
    event.shiftKey && (active === first || active === dialog)
      ? last
      : !event.shiftKey && active === last
        ? first
        : null;
  if (!next) return;
  event.preventDefault();
  next.focus();
}
