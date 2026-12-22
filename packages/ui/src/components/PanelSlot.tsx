import type { ReactNode } from "react";
import type { PanelLoadState } from "../panelLoads.js";
import { ErrorState, Skeleton } from "./primitives.js";

/**
 * Keeps load problems next to the panel they affect. Data that never loaded is
 * not rendered, so an empty list always means the gateway reported none.
 */
export function PanelSlot({
  title,
  state,
  onRetry,
  children,
}: {
  title: string;
  state: PanelLoadState | undefined;
  onRetry: () => void;
  children: ReactNode;
}) {
  return (
    <>
      {state?.error ? <ErrorState title={title} detail={state.error} onRetry={onRetry} /> : null}
      {state?.loaded ? children : state?.error ? null : <Skeleton />}
    </>
  );
}
