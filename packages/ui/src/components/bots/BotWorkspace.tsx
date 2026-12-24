import { BotStudio, resources } from "./BotStudio.js";
import { useState, useEffect, useRef } from "react";
import { botTabs, type BotTab } from "../../consoleNav.js";
import { botHref } from "../../botNavigation.js";
import { botPreference } from "../../sessionMemory.js";
import { threadKey } from "../../chatStore.js";
import { navigate, replaceRoute } from "../../router.js";
import { botPanels } from "../../panelLoads.js";
import { replay, type Delta } from "../../botEventStore.js";
import type { Bot, Activity, Run } from "../../botStore.js";
import { status } from "../../botSelectors.js";
import { Composer } from "../chat/Composer.js";
import { ScopedTranscript } from "../chat/ChatView.js";
import { BotOverview } from "./BotOverview.js";
import { BotContextSidebar, type Thread } from "./BotContextSidebar.js";
import { useBots } from "./BotPlatformProvider.js";
import { Portrait } from "./BotRail.js";

type Panel = { items: Activity[] };
function ActivityList({ id }: { id: string }) {
  const { client, selected } = useBots()!;
  const [data, set] = useState<Panel>();
  const [error, fail] = useState(false);
  useEffect(() => {
    let live = true;
    client
      .call<Panel>(botPanels.activity, { botId: id })
      .then((v) => live && set(v))
      .catch(() => live && fail(true));
    return () => {
      live = false;
    };
  }, [id, client, selected?.latest?.runId]);
  if (error) return <p role="alert">Could not load activity.</p>;
  if (!data) return <p>Loading…</p>;
  const rows = data.items.map((a) => (
    <li key={a.runId}>
      <a
        href={a.family === "workflow" ? botHref(id, "workflows") : botHref(id, "chat", a.sessionId)}
      >
        {new Date(a.timestamp).toLocaleString()} · {a.reason || a.status}
      </a>
    </li>
  ));
  return rows.length ? (
    <ul className="space-y-3 rounded-xl bg-vp-surface p-5">{rows}</ul>
  ) : (
    <p>No activity yet.</p>
  );
}

function Conversation({ bot, sessionId }: { bot: Bot; sessionId?: string }) {
  const p = useBots()!;
  const { client, drafts, pending } = p;
  const botId = bot.botId;
  const key = threadKey(botId, sessionId);
  const [text, set] = useState(drafts.get(key) ?? "");
  const [turns, history] = useState<{ role: string; content: string }[]>([]);
  const [stream, show] = useState("");
  const [error, fail] = useState("");
  const [sending, busy] = useState(false);
  const [ready, loaded] = useState(!sessionId);
  const run = bot.active.find((r) => r.sessionId === sessionId);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    client
      .call<{ turns: typeof turns }>("botSessions.get", { botId, sessionId })
      .then((result) => {
        if (!current) return;
        history(result.turns);
        loaded(true);
        botPreference(p.base, botId, sessionId);
      })
      .catch(() => current && fail("Conversation unavailable."));
    return () => {
      current = false;
    };
  }, [sessionId, bot.latest?.runId, run?.runId, client]);
  useEffect(() => {
    if (!sessionId || !ready || !p.online) return;
    const mark = () => {
      if (document.visibilityState === "visible")
        void client
          .call("botActivity.read", { botId, sessionId })
          .catch(() => fail("Could not mark as read."));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [ready, sessionId, p.online, bot.latest?.runId, client]);
  useEffect(() => {
    if (!run || !p.online) {
      show("");
      return;
    }
    let current = true,
      afterSequence = 0,
      output = "";
    async function update(identity: Run) {
      try {
        const result = await client.call<{
          events: Delta[];
          partial?: string;
          cursor: number;
          status: string;
          resyncRequired: boolean;
        }>("botChat.status", { ...identity, afterSequence });
        if (!current) return;
        afterSequence = result.cursor;
        output = result.resyncRequired
          ? (result.partial ?? "Receiving reply…")
          : output + replay(identity, result.events);
        show(output);
        if (result.status !== "running") {
          p.refresh();
          return;
        }
      } catch {
        if (current) fail("Stream interrupted. Reconnecting…");
      }
      if (current) timer = window.setTimeout(() => update(identity), 500);
    }
    let timer: number;
    void update(run);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [run?.runId, client, p.online]);
  async function send(prompt: string) {
    if (pending.has(key) || run) return;
    const hash = location.hash;
    pending.add(key);
    busy(true);
    fail("");
    try {
      const id =
        sessionId ??
        (await client.call<Thread>("botSessions.create", { botId, title: prompt.slice(0, 64) }))
          .sessionId;
      await client.call("botChat.send", {
        botId,
        sessionId: id,
        prompt,
        clientMessageId: crypto.getRandomValues(new Uint32Array(4)).join("-"),
      });
      if (drafts.get(key)?.trim() === prompt) {
        drafts.delete(key);
        set("");
      }
      p.refresh();
      if (!sessionId) botPreference(p.base, botId, id);
      if (!sessionId && live.current && hash === location.hash)
        replaceRoute(botHref(botId, "chat", id));
    } catch {
      fail("Message could not be sent. Your draft is saved.");
    } finally {
      pending.delete(key);
      busy(false);
    }
  }
  const last = bot.latest;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ScopedTranscript turns={turns} stream={run ? stream : ""} name={bot.name} />
      {last && last.sessionId === sessionId && last.status === "failed" && (
        <p role="status">{last.reason || "Run failed"}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {bot.status === "active" && (
        <Composer
          scoped
          draft={{ text, images: [], agentId: botId }}
          online={ready && p.online}
          running={!!run}
          sending={sending || !!run}
          stopping={false}
          posture="Installation permissions"
          agents={[]}
          visionReady={false}
          regulatoryOn={p.regulatory}
          onDraft={(patch) => {
            if (patch.text !== undefined) {
              drafts.set(key, patch.text);
              set(patch.text);
            }
          }}
          onSend={(input) => void send(input.text)}
          onStop={() => {
            if (run)
              void client.call("botChat.cancel", { ...run }).catch(() => fail("Stop failed."));
          }}
          onDismissFailure={() => fail("")}
        />
      )}
    </div>
  );
}
export function BotWorkspace({
  bot,
  tab,
  thread,
  studioRoute,
}: {
  studioRoute?: boolean;
  bot: Bot;
  tab: BotTab;
  thread?: string;
}) {
  const { client, base, online, drafts } = useBots()!;
  const botId = bot.botId;
  const [threads, set] = useState<Thread[]>([]);
  const [error, fail] = useState("");
  const [creating, busy] = useState(false);
  const [resolved, resolve] = useState(false);
  useEffect(() => {
    let current = true;
    const hash = location.hash;
    if (tab === "chat" || tab === "overview")
      client
        .call<{ sessions: Thread[] }>("botSessions.list", { botId })
        .then(({ sessions }) => {
          if (!current) return;
          set(sessions);
          resolve(true);
          const saved =
            botPreference(base, botId) ??
            bot.active.find((r) => r.family !== "workflow")?.sessionId ??
            (bot.latest?.family !== "workflow" ? bot.latest?.sessionId : undefined);
          if (
            tab === "chat" &&
            !thread &&
            !drafts.has(threadKey(botId)) &&
            hash === location.hash &&
            sessions.some((s) => s.sessionId === saved)
          )
            replaceRoute(botHref(botId, "chat", saved));
        })
        .catch(() => current && fail("Could not load conversations."));
    const mark = () => {
      if (tab !== "chat" && online && document.visibilityState === "visible")
        void client
          .call("botActivity.read", { botId })
          .catch(() => fail("Could not mark as read."));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", mark);
    };
  }, [client, tab, thread, bot.latest?.runId, online]);
  async function create() {
    if (creating) return;
    const hash = location.hash;
    busy(true);
    try {
      const result = await client.call<Thread>("botSessions.create", { botId });
      if (location.hash === hash) navigate(botHref(botId, "chat", result.sessionId));
    } catch {
      fail("Could not create a conversation.");
    } finally {
      busy(false);
    }
  }
  const [studio, openStudio] = useState(false);
  const Resource = resources[tab as keyof typeof resources];
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center gap-3">
        <Portrait bot={bot} />
        <button className="rounded-lg bg-vp-fill px-3 py-2" onClick={() => openStudio(true)}>
          Open Studio
        </button>
        {(studio || studioRoute) && (
          <BotStudio
            botId={botId}
            close={() => {
              openStudio(false);
              if (studioRoute) replaceRoute(botHref(botId));
            }}
          />
        )}
        <div className="min-w-0">
          <h2 className="truncate font-semibold">
            {bot.name} · {botId}
          </h2>
          <p className="text-sm">
            {status(bot)} {bot.status !== "active" && " · Read only"}
          </p>
        </div>
      </div>
      <nav aria-label="Bot workspace" className="flex shrink-0 gap-1 overflow-x-auto text-sm">
        {botTabs.map((t) => (
          <a
            key={t}
            href={botHref(botId, t, t === "chat" ? thread : undefined)}
            className="rounded-lg px-3 py-2 capitalize aria-[current=page]:bg-vp-fill"
            aria-current={tab === t ? "page" : undefined}
          >
            {t}
          </a>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {tab === "overview" ? (
        <BotOverview bot={bot} threads={threads} />
      ) : tab === "chat" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
          <BotContextSidebar
            threads={threads}
            id={botId}
            current={thread}
            create={bot.status === "active" && online ? create : undefined}
          />
          {thread || resolved ? (
            <Conversation key={threadKey(botId, thread)} bot={bot} sessionId={thread} />
          ) : (
            <p>Loading conversations…</p>
          )}
        </div>
      ) : Resource ? (
        <div className="bot-editor overflow-auto p-2">
          <Resource botId={botId} />
        </div>
      ) : (
        <ActivityList id={botId} />
      )}
    </section>
  );
}
