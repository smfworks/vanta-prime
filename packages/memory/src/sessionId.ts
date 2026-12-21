const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Session identifiers are used as JSONL filenames. Accept a safe slug,
 * UUID, or namespaced token: letters, digits, `.`, `_`, `:`, and `-`.
 * Reject path traversal (`..`), separators (`/`, `\`), and empty values.
 */
export function isValidSessionId(sessionId: unknown): sessionId is string {
  if (typeof sessionId !== "string") return false;
  if (sessionId.length === 0 || sessionId.length > 128) return false;
  if (sessionId.includes("..")) return false;
  if (sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("\0")) {
    return false;
  }
  return SESSION_ID_PATTERN.test(sessionId);
}

export function assertValidSessionId(sessionId: unknown): string {
  if (!isValidSessionId(sessionId)) {
    throw new Error("Invalid session id");
  }
  return sessionId;
}
