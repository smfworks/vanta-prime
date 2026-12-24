import type { FormEvent } from "react";
import { Timestamp } from "./components/primitives.js";

export interface SessionSummary {
  sessionId: string;
  title: string;
  turnCount: number;
  updatedAt: string;
  lastPreview: string;
}

export interface SessionSearchHit {
  sessionId: string;
  role: string;
  timestamp: string;
  snippet: string;
  rank: number;
}

/** The gateway uses the id as a title when a session has no user message. */
export function sessionTitle(
  session: Pick<SessionSummary, "sessionId" | "title"> | undefined
): string {
  if (!session?.title || session.title === session.sessionId) return "Untitled session";
  // Image metadata follows the message text and may be cut short.
  return session.title.replace(/\s*\[image mimeType=.*$/s, "") || "Image";
}

export function SessionsPanel(props: {
  sessions: SessionSummary[];
  activeSessionId: string;
  searchQuery: string;
  searchHits: SessionSearchHit[];
  searching: boolean;
  disabled: boolean;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onSearchQuery: (value: string) => void;
  onSearch: (event: FormEvent) => void;
}) {
  return (
    <section id="sessions" aria-label="Sessions" className="vp-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
        <div>
          <div className="text-xs text-vp-muted">Conversation history</div>
          <h2 className="text-sm font-semibold text-vp-text">Sessions</h2>
        </div>
        <button
          type="button"
          onClick={props.onNewSession}
          disabled={props.disabled}
          className="vp-button-primary inline-flex cursor-pointer items-center justify-center rounded-xl px-3 py-2 text-xs font-semibold disabled:cursor-not-allowed"
        >
          New session
        </button>
      </div>

      <form onSubmit={props.onSearch} className="border-b border-vp-border/70 px-4 py-3">
        <label className="sr-only" htmlFor="session-search">
          Search sessions
        </label>
        <div className="flex gap-2">
          <input
            id="session-search"
            value={props.searchQuery}
            onChange={(event) => props.onSearchQuery(event.target.value)}
            placeholder="Search sessions…"
            disabled={props.disabled}
            className="vp-control min-w-0 flex-1 rounded-xl px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={props.disabled || !props.searchQuery.trim()}
            className="vp-button-ghost shrink-0 cursor-pointer rounded-xl px-3 py-2 text-xs font-semibold disabled:cursor-not-allowed"
          >
            Search
          </button>
        </div>
      </form>

      {props.searchHits.length > 0 && (
        <div className="border-b border-vp-border/70 px-4 py-3" aria-label="Session search results">
          <div className="mb-2 text-xs text-vp-muted">
            {props.searching ? "Searching" : "Matches"}
          </div>
          <ul className="space-y-2">
            {props.searchHits.map((hit, index) => (
              <li key={`${hit.sessionId}-${hit.timestamp}-${index}`}>
                <button
                  type="button"
                  onClick={() => props.onSelectSession(hit.sessionId)}
                  className="w-full cursor-pointer rounded-xl border border-vp-border/70 bg-vp-void/40 px-3 py-2 text-left transition hover:border-vp-electric/40"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-semibold text-vp-text">
                      {sessionTitle(
                        props.sessions.find((session) => session.sessionId === hit.sessionId)
                      )}
                    </span>
                    <span className="shrink-0 text-vp-muted">
                      <Timestamp value={hit.timestamp} relative />
                    </span>
                  </div>
                  <div className="mt-1 text-xs leading-5 text-vp-muted">{hit.snippet}</div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="space-y-2 px-4 py-3" aria-label="Session list">
        {props.sessions.length === 0 ? (
          <li className="rounded-xl border border-dashed border-vp-border/70 px-3 py-4 text-center text-xs text-vp-muted">
            No saved sessions yet. Start a task to create one.
          </li>
        ) : (
          props.sessions.map((session) => {
            const active = session.sessionId === props.activeSessionId;
            return (
              <li key={session.sessionId}>
                <button
                  type="button"
                  onClick={() => props.onSelectSession(session.sessionId)}
                  aria-current={active ? "true" : undefined}
                  data-session-id={session.sessionId}
                  className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? "border-vp-electric/40 bg-vp-electric/10"
                      : "border-vp-border/70 bg-vp-void/30 hover:border-vp-electric/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-vp-text">
                      {sessionTitle(session)}
                    </span>
                    <span className="shrink-0 text-xs text-vp-muted">
                      <Timestamp value={session.updatedAt} relative />
                    </span>
                  </div>
                  {session.lastPreview && (
                    <div className="mt-1 truncate text-xs text-vp-muted">{session.lastPreview}</div>
                  )}
                </button>
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}

export function createSessionId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `sess_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export const ACTIVE_SESSION_STORAGE_KEY = "vp_active_session";

export function sortedThreads<T extends { pinned?: boolean; archived?: boolean; title: string }>(
  threads: T[],
  query: string,
  archive: boolean
) {
  return threads
    .filter((t) => !!t.archived === archive && t.title.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
}
