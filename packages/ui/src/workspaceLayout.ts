export function workspaceBreakpoint(width: number) {
  if (width < 480) return "phone";
  if (width < 768) return "compact";
  if (width < 1024) return "tablet";
  if (width < 1280) return "desktop";
  if (width < 1440) return "standard";
  if (width < 1680) return "wide";
  return "expanded";
}

export type InspectorPreference = "auto" | "overlay";
const key = "vanta-prime.inspector";

export function readInspectorPreference(): InspectorPreference {
  try {
    return localStorage.getItem(key) === "overlay" ? "overlay" : "auto";
  } catch {
    return "auto";
  }
}

export function saveInspectorPreference(value: InspectorPreference) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The in-memory preference still applies.
  }
}

export function inspectorMode(viewport: number, available: number, preference: InspectorPreference, rem = 16) {
  const size = workspaceBreakpoint(viewport);
  // Sessions, inspector, two gaps and a readable conversation.
  const minimum = (14 + 20 + 2 + 42.5) * rem;
  return preference === "auto" && (size === "wide" || size === "expanded") && available >= minimum
    ? "docked" : "overlay";
}
