import { Skeleton } from "../ui/Skeleton.js";
import { EmptyState } from "../ui/EmptyState.js";
import { ErrorState } from "../ui/ErrorState.js";
import { LiveStatus } from "../ui/LiveStatus.js";
import { storedDraft, draftEnabled, managedDraft } from "../../chatDrafts.js";
import { submissionId, provisionalSession } from "../../sessionMemory.js";
import { reconcile } from "../../chatStreaming.js";
import { quote, type ChatBlock } from "../../chatBlocks.js";
import { AttachmentTray, readAttachments, type Attachment } from "../chat/AttachmentTray.js";
import { ContextMeter } from "../chat/ContextMeter.js";
import type { Usage } from "../../contextMeter.js";
import { BotStudio, resources } from "./BotStudio.js";
import { useState, useEffect, useRef } from "react";
import { botTabs, type BotTab } from "../../consoleNav.js";
import { botHref } from "../../botNavigation.js";
import { botPreference } from "../../sessionMemory.js";
import { threadKey } from "../../chatStore.js";
import { navigate, replaceRoute } from "../../router.js";
import { botPanels } from "../../panelLoads.js";
import { type Delta } from "../../botEventStore.js";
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
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    client
      .call<Panel>(botPanels.activity, { botId: id })
      .then((v) => {
        if (!Array.isArray(v?.items)) throw Error("Invalid activity list");
        if (live) {
          fail(false);
          set(v);
        }
      })
      .catch(() => live && fail(true));
    return () => {
      live = false;
    };
  }, [id, client, selected?.latest?.runId, attempt]);
  if (error)
    return (
      <ErrorState
        title="Could not load activity."
        onRetry={() => {
          fail(false);
          retry((n) => n + 1);
        }}
      />
    );
  if (!data) return <Skeleton label="Loading activity" />;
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
    <EmptyState title="No activity yet.">Completed runs will appear here.</EmptyState>
  );
}

function Conversation({ bot, sessionId, jump }: { jump?: number; bot: Bot; sessionId?: string }) {
  const p = useBots()!;
  const { client, drafts, pending } = p;
  const botId = bot.botId;
  const key = threadKey(botId, sessionId);
  const [text, set] = useState(() => drafts.get(key) ?? storedDraft(p.base, key));
  const [files, attach] = useState<Attachment[]>(
    () => p.files.get(key) ?? managedDraft(p.base, key).map((file) => ({ ...file, content: "" }))
  );
  const [uploading, upload] = useState(false);
  useEffect(() => {
    if (files.length) p.files.set(key, files);
    else p.files.delete(key);
    managedDraft(
      p.base,
      key,
      files.flatMap(({ name, assetId }) => (assetId ? [{ name, assetId }] : []))
    );
  }, [files, key, p.files, p.base]);
  const [durable, remember] = useState(() => draftEnabled(p.base, key));
  const [artifacts, link] = useState<string[]>([]);
  const [steps, trace] = useState<string[]>([]);
  const [tokens, count] = useState(0);
  const [historyLimit, limit] = useState<number>();
  const [usage, measure] = useState<Usage>();
  const [stopping, stop] = useState(false);
  const [submitted, track] = useState<Run>();
  function change(value: string) {
    drafts.set(key, value);
    set(value);
  }
  useEffect(() => {
    const save = () => {
      if (drafts.get(key) === text) storedDraft(p.base, key, text);
    };
    const timer = setTimeout(save, 250);
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [text, key, p.base, drafts, durable]);
  async function add(list: FileList) {
    if (uploading) return;
    try {
      upload(true);
      const added = await readAttachments(list);
      if (artifacts.length + files.length + added.length > 8)
        throw Error("Choose at most eight files");
      const staged = await Promise.all(
        added.map(async (file) => {
          if (!sessionId) return file;
          const { assetId } = await client.call<{ assetId: string }>("botContext.attach", {
            botId,
            sessionId,
            ...file,
          });
          return { ...file, assetId };
        })
      );
      attach((prev) => [...prev, ...staged].slice(0, 8));
      fail("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      upload(false);
    }
  }
  const [turns, history] = useState<ChatBlock[]>([]);
  const [stream, show] = useState("");
  const [error, fail] = useState("");
  const [sending, busy] = useState(false);
  const [ready, loaded] = useState(!sessionId);
  const run =
    bot.active.find((r) => r.sessionId === sessionId && r.family !== "workflow") ?? submitted;
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!sessionId || !p.online) return;
    let current = true;
    client
      .call<{ turns: typeof turns; context: { tokens: number; historyCharacterLimit?: number } }>(
        "botSessions.get",
        {
          botId,
          sessionId,
        }
      )
      .then((result) => {
        if (!current) return;
        history(result.turns);
        count(result.context?.tokens ?? 0);
        limit(result.context?.historyCharacterLimit);
        fail((old) => (old === "Conversation unavailable." ? "" : old));
        measure(result.turns.findLast((t) => t.usage)?.usage);
        if (!run) {
          show("");
          trace([]);
          stop(false);
        }
        loaded(true);
        botPreference(p.base, botId, sessionId);
      })
      .catch(() => current && fail("Conversation unavailable."));
    return () => {
      current = false;
    };
  }, [sessionId, bot.latest?.runId, run?.runId, client, p.online]);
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
        }>(afterSequence ? "botChat.status" : "botChat.reconcile", { ...identity, afterSequence });
        if (!current) return;
        const next = reconcile(identity, afterSequence, output, result);
        afterSequence = next.cursor;
        output = next.text;
        if (next.steps.length) trace((prev) => [...prev, ...next.steps].slice(-100));
        fail((old) => (old.startsWith("Stream interrupted") ? "" : old));
        show(output);
        if (result.status !== "running") {
          track(undefined);
          p.refresh();
          return;
        }
      } catch {
        if (current) fail("Stream interrupted. Reconnecting…");
      }
      if (current) timer = window.setTimeout(() => update(identity), 500);
    }
    let timer: number;
    trace([]);
    void update(run);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [run?.runId, client, p.online]);
  async function branch(index: number, retry: boolean) {
    if (!sessionId || sending || !p.online) return;
    const original = turns[index].content;
    const hash = location.hash;
    busy(true);
    try {
      const row = await client.call<Thread>("botSessions.branch", {
        botId,
        sessionId,
        beforeIndex: index,
      });
      const target = threadKey(botId, row.sessionId);
      drafts.set(target, original);
      storedDraft(p.base, target, original);
      if (retry) {
        await client.call("botChat.send", {
          botId,
          sessionId: row.sessionId,
          prompt: original,
          clientMessageId: submissionId(p.base, target, original),
        });
        submissionId(p.base, target, "", true);
        drafts.delete(target);
        storedDraft(p.base, target, "");
        p.refresh();
      }
      if (live.current && hash === location.hash) navigate(botHref(botId, "chat", row.sessionId));
    } catch {
      fail("Branch could not be completed. Original conversation preserved.");
    } finally {
      busy(false);
    }
  }
  async function send(prompt: string) {
    if (pending.has(key) || run || uploading) return;
    const hash = location.hash;
    pending.add(key);
    busy(true);
    fail("");
    try {
      const id =
        sessionId ??
        p.provisional.get(key) ??
        provisionalSession(p.base, key) ??
        (await client.call<Thread>("botSessions.create", { botId, title: prompt.slice(0, 64) }))
          .sessionId;
      if (!sessionId) {
        p.provisional.set(key, id);
        provisionalSession(p.base, key, id);
        botPreference(p.base, botId, id);
      }
      const target = threadKey(botId, id);
      const clientMessageId = submissionId(
        p.base,
        target,
        JSON.stringify([prompt, files.map((f) => f.assetId ?? f.name), artifacts])
      );
      const attachments = await Promise.all(
        files.map((file) =>
          file.assetId
            ? { assetId: file.assetId }
            : client.call<{ assetId: string }>("botContext.attach", {
                botId,
                sessionId: id,
                ...file,
              })
        )
      );
      attachments.push(...artifacts.map((assetId) => ({ assetId })));
      const identity = await client.call<Run>("botChat.send", {
        botId,
        sessionId: id,
        prompt,
        clientMessageId,
        attachments,
      });
      submissionId(p.base, target, "", true);
      p.provisional.delete(key);
      provisionalSession(p.base, key, "");
      if (p.files.get(key) === files) {
        p.files.delete(key);
        managedDraft(p.base, key, []);
      }
      link((prev) => prev.filter((id) => !artifacts.includes(id)));
      if (sessionId) track(identity);
      attach((prev) => prev.filter((f) => !files.includes(f)));
      if ((drafts.get(key) ?? text).trim() === prompt) {
        drafts.delete(key);
        storedDraft(p.base, key, "");
        set("");
      }
      p.refresh();
      if (!sessionId && drafts.get(key) && live.current) {
        const next = drafts.get(key)!;
        drafts.set(target, next);
        storedDraft(p.base, target, next);
        drafts.delete(key);
        storedDraft(p.base, key, "");
      }
      if (!sessionId && live.current && hash === location.hash) {
        const focus = document.activeElement?.id === "chat-message";
        replaceRoute(botHref(botId, "chat", id));
        if (focus)
          requestAnimationFrame(() => {
            if (document.activeElement === document.body)
              document.getElementById("chat-message")?.focus();
          });
      }
    } catch {
      p.refresh();
      fail(
        "Delivery unconfirmed. Your draft is saved. Retry with Send to check the same submission."
      );
    } finally {
      pending.delete(key);
      busy(false);
    }
  }
  const last = bot.latest;
  const response = run
    ? bot.approval ? "waiting" : "running"
    : last?.sessionId === sessionId ? last?.status : undefined;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <LiveStatus state={response} />
      <ScopedTranscript
        turns={turns}
        stream={stream}
        steps={steps}
        jump={jump}
        name={bot.name}
        attach={(id) => {
          if (artifacts.length + files.length < 8) link((prev) => [...new Set([...prev, id])]);
          else fail("Choose at most eight files");
        }}
        branch={bot.status === "active" ? branch : undefined}
        reply={(value) => {
          change((text ? text + "\n" : "") + quote(value));
          document.getElementById("chat-message")?.focus();
        }}
      />
      {last && last.sessionId === sessionId && last.status === "failed" && (
        <p role="status">
          {last.reason || "Run failed"}{" "}
          {turns.some((t) => t.role === "user") && (
            <button
              onClick={() =>
                branch(
                  turns.findLastIndex((t) => t.role === "user"),
                  true
                )
              }
            >
              Retry in branch
            </button>
          )}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {bot.status === "active" && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void add(e.dataTransfer.files);
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              void add(e.clipboardData.files);
            }
          }}
        >
          <div className="mx-auto max-w-[760px] text-sm">
            <input
              id="remember-chat"
              type="checkbox"
              checked={durable}
              onChange={(e) => {
                const value = e.target.checked;
                draftEnabled(p.base, key, value);
                remember(value);
                managedDraft(
                  p.base,
                  key,
                  value
                    ? files.flatMap(({ name, assetId }) => (assetId ? [{ name, assetId }] : []))
                    : []
                );
                storedDraft(p.base, key, value ? text : "");
              }}
            />{" "}
            <label htmlFor="remember-chat">Remember draft for 7 days</label>
            <ContextMeter
              tokens={tokens}
              text={text}
              usage={usage}
              historyLimit={historyLimit}
              attachments={files.length + artifacts.length}
            />
            {artifacts.map((id, i) => (
              <button key={id} onClick={() => link((prev) => prev.filter((a) => a !== id))}>
                Remove output {i + 1}
              </button>
            ))}
            {uploading && <p role="status">Preparing attachments…</p>}
            <AttachmentTray
              files={files}
              add={add}
              remove={(f) => {
                attach((prev) => prev.filter((item) => item !== f));
                if (f.assetId && !sending)
                  void client
                    .call("botAssets.remove", { botId, assetId: f.assetId })
                    .catch(() => fail("Could not remove stored file."));
              }}
            />
          </div>
          <Composer
            scoped
            draft={{ text, images: [], agentId: botId }}
            online={ready && p.online}
            running={!!run}
            sending={sending || !!run || uploading}
            stopping={stopping}
            posture="Installation permissions"
            agents={[]}
            visionReady={false}
            regulatoryOn={p.regulatory}
            onDraft={(patch) => {
              if (patch.text !== undefined) {
                change(patch.text);
              }
            }}
            onSend={(input) => void send(input.text)}
            onStop={() => {
              if (run) {
                stop(true);
                void client
                  .call("botChat.cancel", { ...run })
                  .then(() => p.refresh())
                  .catch(() => {
                    stop(false);
                    fail("Stop failed.");
                  });
              }
            }}
            onDismissFailure={() => fail("")}
          />
        </div>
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
  const [hit, jump] = useState<{ sessionId: string; index: number }>();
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
          const startKey = threadKey(botId);
          const pendingId = provisionalSession(base, startKey);
          const recovering = pendingId && bot.active.some((r) => r.sessionId === pendingId);
          const pinnedDraft = storedDraft(base, startKey);
          const saved =
            (recovering ? pendingId : undefined) ??
            botPreference(base, botId) ??
            bot.active.find((r) => r.family !== "workflow")?.sessionId ??
            (bot.latest?.family !== "workflow" ? bot.latest?.sessionId : undefined);
          if (
            tab === "chat" &&
            !thread &&
            (recovering || (!drafts.has(startKey) && !pinnedDraft)) &&
            hash === location.hash &&
            sessions.some((s) => !s.archived && s.sessionId === saved)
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
            jump={jump}
            update={(row) =>
              set((prev) => prev.map((t) => (t.sessionId === row.sessionId ? row : t)))
            }
            create={bot.status === "active" && online ? create : undefined}
          />
          {thread || resolved ? (
            <Conversation
              jump={hit && hit.sessionId === thread ? hit.index : undefined}
              key={threadKey(botId, thread)}
              bot={bot}
              sessionId={thread}
            />
          ) : (
            <Skeleton label="Loading conversations" />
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
