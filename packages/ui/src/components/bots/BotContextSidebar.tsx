import { sessionTitle } from "../../SessionsPanel.js";
import { botHref } from "../../botNavigation.js";
export interface Thread {
  sessionId: string;
  title: string;
}
export function BotContextSidebar({
  threads,
  id,
  current,
  create,
}: {
  threads: Thread[];
  id: string;
  current?: string;
  create?: () => void;
}) {
  return (
    <nav
      aria-label="Bot conversations"
      className="vp-scroll flex shrink-0 gap-2 overflow-auto text-sm lg:w-[220px] lg:flex-col"
    >
      {create && (
        <button id="new-bot-thread" className="shrink-0 rounded-lg bg-vp-fill p-3" onClick={create}>
          New conversation
        </button>
      )}
      {threads.map((t) => (
        <a
          className="max-w-52 shrink-0 truncate rounded-lg p-3 aria-[current=page]:bg-vp-elevated"
          key={t.sessionId}
          aria-current={current === t.sessionId ? "page" : undefined}
          href={botHref(id, "chat", t.sessionId)}
        >
          {sessionTitle(t)}
        </a>
      ))}
    </nav>
  );
}
