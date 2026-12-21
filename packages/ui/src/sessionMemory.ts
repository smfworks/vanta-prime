import { ACTIVE_SESSION_STORAGE_KEY, createSessionId } from "./SessionsPanel.js";

export function readStoredSessionId(): string {
  try {
    const stored = window.localStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
    if (stored && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(stored) && !stored.includes("..")) {
      return stored;
    }
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
  return createSessionId();
}

export function persistSessionId(sessionId: string): void {
  try {
    window.localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, sessionId);
  } catch {
    // ignore
  }
}
