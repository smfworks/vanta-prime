import { useSyncExternalStore } from "react";
import { areaById, viewById, type AreaId, type ViewId } from "./consoleNav.js";

import { workspacePath, botHref, type Workspace } from "./botNavigation.js";
export interface Route {
  studio?: boolean;
  workspace?: Workspace;
  area: AreaId;
  view: ViewId;
  /** Only set for chat routes such as #/chat/<sessionId>. */
  sessionId?: string;
  /** Only set for #/settings/capabilities/<key>: the control to scroll to. */
  capability?: string;
}

const HOME: Route = { area: "chat", view: "conversation" };
const CAPABILITY_KEY = /^[A-Za-z]+\.[A-Za-z]+$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function isRoutableSessionId(value: string): boolean {
  return SESSION_ID.test(value) && !value.includes("..");
}

/** Unknown areas fall back to Chat; unknown views fall back to the area default. */
export function parseRoute(hash: string): Route {
  const segments = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const workspace = workspacePath(segments, isRoutableSessionId);
  if (workspace)
    return {
      ...HOME,
      workspace,
      ...(workspace.kind === "bot" && segments[2] === "studio" ? { studio: true } : {}),
    };
  // Agents moved from Library to Settings. Saved links to the old address still work.
  if (segments[0] === "library" && segments[1] === "agents") segments[0] = "settings";
  const area = areaById(segments[0] ?? "");
  if (!area) return HOME;
  if (area.id === "chat") {
    let sessionId = "";
    try {
      sessionId = decodeURIComponent(segments[1] ?? "");
    } catch {
      // A malformed escape is treated as a missing session id.
    }
    return isRoutableSessionId(sessionId) ? { ...HOME, sessionId } : HOME;
  }
  const view = viewById(area.id, segments[1] ?? "") ?? area.views[0];
  const capability = view.id === "capabilities" ? (segments[2] ?? "") : "";
  return {
    area: area.id,
    view: view.id,
    ...(CAPABILITY_KEY.test(capability) ? { capability } : {}),
  };
}

export function formatRoute(route: Route): string {
  const w = route.workspace;
  if (w)
    return w.kind === "fleet"
      ? "#/fleet"
      : route.studio
        ? botHref(w.botId) + "/studio"
        : botHref(w.botId, w.tab, w.thread);
  if (route.area === "chat") {
    return route.sessionId ? `#/chat/${encodeURIComponent(route.sessionId)}` : "#/chat";
  }
  const base = `#/${route.area}/${route.view}`;
  return route.capability ? `${base}/${route.capability}` : base;
}

/** Links to one capability control. Opening it never changes the setting. */
export function capabilityHref(capability: string): string {
  return formatRoute({ area: "settings", view: "capabilities", capability });
}

export function areaHref(area: AreaId, sessionId?: string): string {
  if (area === "chat") return formatRoute({ ...HOME, sessionId });
  const found = areaById(area);
  return found ? formatRoute({ area, view: found.views[0].id }) : formatRoute(HOME);
}

/** Adds a history entry. The hashchange event updates every subscriber. */
export function navigate(hash: string): void {
  if (window.location.hash !== hash) window.location.hash = hash;
}

/** Rewrites the current history entry, for canonical URLs. */
export function replaceRoute(hash: string): void {
  if (window.location.hash === hash) return;
  window.history.replaceState(window.history.state, "", hash);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return parseRoute(hash);
}
