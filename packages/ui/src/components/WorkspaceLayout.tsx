import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { inspectorMode, readInspectorPreference, saveInspectorPreference } from "../workspaceLayout.js";
import { keepTabInside, useModalDialog } from "./ui/useModalDialog.js";

function Drawer({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalDialog(ref);
  return (
    <dialog ref={ref} aria-label="Inspector" onKeyDown={keepTabInside}
      onCancel={close} onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      className="ml-auto h-full max-h-none w-full max-w-[22rem] bg-vp-elevated text-vp-text shadow-vp-raised backdrop:bg-vp-scrim/60">
      {children}
    </dialog>
  );
}

export function WorkspaceLayout({ children, inspector, close }: {
  children: ReactNode;
  inspector: ReactNode;
  close: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [canDock, setCanDock] = useState(false);
  const [preference, setPreference] = useState(readInspectorPreference);
  useLayoutEffect(() => {
    const node = grid.current!;
    const measure = () => setCanDock(inspectorMode(window.innerWidth, node.clientWidth,
      "auto", parseFloat(getComputedStyle(document.documentElement).fontSize)) === "docked");
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const docked = canDock && preference === "auto";
  const pane = inspector && (
    <div data-inspector-mode={docked ? "docked" : "overlay"} className="flex h-full min-h-0 flex-col">
      {canDock && (
        <button type="button" className="vp-button-ghost mb-1 rounded-md py-1 text-sm" onClick={() => {
          const next = docked ? "overlay" : "auto";
          setPreference(next);
          saveInspectorPreference(next);
        }}>
          {docked ? "Float inspector" : "Dock inspector"}
        </button>
      )}
      {inspector}
    </div>
  );
  return (
    <div ref={grid} className={`grid min-h-0 flex-1 grid-cols-1 grid-rows-1 gap-4 ${
      inspector && docked ? "lg:grid-cols-[14rem_minmax(0,1fr)_20rem]" : "lg:grid-cols-[14rem_minmax(0,1fr)]"
    }`}>
      {children}
      {pane && !docked ? <Drawer close={close}>{pane}</Drawer> : pane}
    </div>
  );
}
