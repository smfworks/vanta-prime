import { botHref } from "../../botNavigation.js";
import type { Thread } from "../bots/BotContextSidebar.js";
export function BranchNavigator({
  threads,
  current,
  id,
}: {
  threads: Thread[];
  current?: string;
  id: string;
}) {
  const root = threads.find((t) => t.sessionId === current)?.parentSessionId ?? current;
  if (!root) return null;
  const family = threads.filter(
    (t) => t.sessionId === root || t.parentSessionId === root || t.parentSessionId === current
  );
  if (family.length < 2) return null;
  return (
    <details open>
      <summary>Branches</summary>
      {family.map((t, i) => (
        <a
          className="block p-1 underline"
          aria-current={t.sessionId === current ? "page" : undefined}
          key={t.sessionId}
          href={botHref(id, "chat", t.sessionId)}
        >
          {t.sessionId === root ? "Original" : "Branch " + i} · {t.title}
        </a>
      ))}
    </details>
  );
}
