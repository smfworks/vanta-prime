import { useState, useEffect } from "react";
import { sessionTitle, sortedThreads } from "../../SessionsPanel.js";
import { botHref } from "../../botNavigation.js";
import { navigate } from "../../router.js";
import { BranchNavigator } from "../chat/BranchNavigator.js";
import { download } from "../../sessionExport.js";
import { useBots } from "./BotPlatformProvider.js";
export interface Thread {
  sessionId: string;
  title: string;
  pinned?: boolean;
  archived?: boolean;
  parentSessionId?: string;
}
type Hit = { sessionId: string; index: number; preview: string };
export function BotContextSidebar({
  threads,
  id,
  current,
  create,
  update,
  jump,
}: {
  threads: Thread[];
  id: string;
  current?: string;
  create?: () => void;
  update: (row: Thread) => void;
  jump: (hit: Hit) => void;
}) {
  const { client } = useBots()!;
  const [query, filter] = useState(""),
    [scope, local] = useState(false),
    [hits, results] = useState<Hit[]>([]),
    [archive, toggle] = useState(false),
    [error, fail] = useState("");
  const row = threads.find((t) => t.sessionId === current);
  const params = { botId: id, sessionId: current };
  useEffect(() => {
    let live = true;
    results([]);
    if (!query.trim()) return;
    const timer = setTimeout(
      () =>
        client
          .call<{ hits: Hit[] }>("botSessions.search", {
            botId: id,
            sessionId: scope ? current : undefined,
            query,
            transcript: true,
          })
          .then((r) => {
            if (live) results(r.hits);
          })
          .catch(() => {
            if (live) fail("Search failed");
          }),
      250
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, current, scope, query, client]);
  async function change(patch: Partial<Thread>) {
    try {
      update(await client.call<Thread>("botSessions.update", { ...params, ...patch }));
    } catch {
      fail("Could not update conversation");
    }
  }
  async function fork() {
    const hash = location.hash;
    try {
      const row = await client.call<Thread>("botSessions.branch", params);
      if (hash === location.hash) navigate(botHref(id, "chat", row.sessionId));
    } catch {
      fail("Could not branch conversation");
    }
  }
  async function save(format: string) {
    try {
      const result = await client.call<{ content: string }>("botSessions.export", {
        ...params,
        format,
      });
      download(result.content, "conversation." + (format === "json" ? "json" : "md"));
    } catch {
      fail("Export failed");
    }
  }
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
      <div className="w-48 shrink-0">
        <label htmlFor="chat-search">Search conversations</label>
        <input
          type="search"
          id="chat-search"
          className="vp-control w-full rounded p-1"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <input
          id="chat-scope"
          type="checkbox"
          checked={scope}
          disabled={!current}
          onChange={(e) => local(e.target.checked)}
        />{" "}
        <label htmlFor="chat-scope">This thread only</label>
        {hits.map((h) => (
          <button
            className="block w-full truncate p-1 text-left"
            key={h.sessionId + h.index}
            onClick={() => {
              jump(h);
              if (current !== h.sessionId) navigate(botHref(id, "chat", h.sessionId));
            }}
          >
            <span className="block truncate text-xs">
              {sessionTitle(threads.find((t) => t.sessionId === h.sessionId))}
            </span>
            {h.preview}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {row && (
        <details className="shrink-0">
          <summary className="cursor-pointer">Manage thread</summary>
          <div className="grid gap-2 p-2">
            <button
              onClick={() => {
                const title = window.prompt("Rename conversation", row.title)?.trim();
                if (title) void change({ title });
              }}
            >
              Rename
            </button>
            <button onClick={() => change({ pinned: !row.pinned })}>
              {row.pinned ? "Unpin" : "Pin"}
            </button>
            <button onClick={() => change({ archived: !row.archived })}>
              {row.archived ? "Restore" : "Archive"}
            </button>
            {create && <button onClick={fork}>Branch conversation</button>}
            <a target="_blank" rel="noopener noreferrer" href={botHref(id, "chat", current)}>
              Open in new tab
            </a>
            <button onClick={() => save("markdown")}>Export Markdown</button>
            <button onClick={() => save("json")}>Export JSON</button>
          </div>
        </details>
      )}
      <BranchNavigator threads={threads} id={id} current={current} />
      <button className="shrink-0" onClick={() => toggle(!archive)}>
        {archive ? "Active threads" : "Archived threads"}
      </button>
      {sortedThreads(threads, query, archive)
        .filter((t) => !scope || t.sessionId === current)
        .map((t) => (
          <a
            key={t.sessionId}
            aria-current={current === t.sessionId ? "page" : undefined}
            className="max-w-52 shrink-0 truncate rounded-lg p-3 aria-[current=page]:bg-vp-elevated"
            href={botHref(id, "chat", t.sessionId)}
          >
            {t.pinned ? "Pinned · " : ""}
            {sessionTitle(t)}
          </a>
        ))}
    </nav>
  );
}
