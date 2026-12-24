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

export function botPreference(base: string, id: string, value?: string) {
  try {
    const key = JSON.stringify(["vp.bot", base, id]);
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function submissionId(base: string, key: string, prompt: string, reset = false) {
  const id = JSON.stringify(["vp.pending", base, key]);
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
  try {
    if (reset) {
      sessionStorage.removeItem(id);
      return nonce;
    }
    const previous = JSON.parse(sessionStorage.getItem(id) ?? "null");
    if (previous?.prompt === prompt) return String(previous.nonce);
    sessionStorage.setItem(id, JSON.stringify({ prompt, nonce }));
  } catch {}
  return nonce;
}

/** Keep the first send tied to one session if the POST response is lost. */
export function provisionalSession(base: string, key: string, sessionId?: string) {
  const id = JSON.stringify(["vp.provisional", base, key]);
  try {
    if (sessionId === "") sessionStorage.removeItem(id);
    else if (sessionId) sessionStorage.setItem(id, sessionId);
    return sessionStorage.getItem(id) ?? undefined;
  } catch {
    return undefined;
  }
}
