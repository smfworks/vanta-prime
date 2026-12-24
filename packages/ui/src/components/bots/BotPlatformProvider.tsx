import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ApprovalRecord } from "../../types.js";
import { Skeleton } from "../ui/Skeleton.js";
import type { BotClient } from "../../botClient.js";
import { fleet, type Bot } from "../../botStore.js";
import { switchBotsKey } from "../../commands.js";
import { botPreference } from "../../sessionMemory.js";
import { botHref } from "../../botNavigation.js";
import { replaceRoute, type Route } from "../../router.js";
import { BotSwitcher } from "./BotSwitcher.js";
import { FleetOverview } from "./FleetOverview.js";
import { BotWorkspace } from "./BotWorkspace.js";

interface Platform {
  bots: Bot[];
  client: BotClient;
  base: string;
  selected?: Bot;
  refresh: () => void;
  open: () => void;
  stale: boolean;
  online: boolean;
  regulatory: boolean;
  drafts: Map<string, string>;
  files: Map<string, import("../chat/AttachmentTray.js").Attachment[]>;
  provisional: Map<string, string>;
  pending: Set<string>;
}
const Loading = createContext(false);
const Context = createContext<Platform | null>(null);
export const useBots = () => useContext(Context);
export function BotPlatformProvider({
  approvals,
  initial,
  client,
  base,
  route,
  children,
  online,
  regulatory,
}: {
  approvals: ApprovalRecord[];
  initial: { current: boolean };
  client?: BotClient;
  base: string;
  route: Route;
  children: ReactNode;
  online: boolean;
  regulatory: boolean;
}) {
  const [bots, set] = useState<Bot[]>();
  const [loading, wait] = useState(true);
  const [error, fail] = useState(false);
  const [show, toggle] = useState(false);
  const refresh = useRef(() => {});
  const local = useMemo(
    () => ({
      files: new Map(),
      provisional: new Map(),
      drafts: new Map<string, string>(),
      pending: new Set<string>(),
    }),
    [client, base]
  );
  const rows = useMemo(
    () =>
      bots?.map((b) => ({
        ...b,
        approval: approvals.some(
          (a) => a.agentId === b.botId && b.active.some((run) => run.sessionId === a.sessionId)
        ),
      })),
    [bots, approvals]
  );
  const w = route.workspace;
  const selected = w?.kind === "bot" ? rows?.find((b) => b.botId === w.botId) : undefined;
  useEffect(() => {
    if (!client || !online) return;
    let live = true,
      busy = false,
      again = false;
    async function load() {
      if (!live || !client) return;
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const rows = await fleet(client);
        if (live) {
          set(rows);
          fail(false);
          if (initial.current && location.hash.startsWith("#/chat/") && rows.length > 1) {
            const saved = botPreference(base, "");
            replaceRoute(
              saved && rows.some((b) => b.botId === saved) ? botHref(saved, "chat") : "#/fleet"
            );
          }
          initial.current = false;
        }
      } catch {
        if (live) fail(true);
      } finally {
        if (live) wait(false);
        busy = false;
        if (again) {
          again = false;
          void load();
        }
      }
    }
    refresh.current = load;
    void client.discover(true).then((state) => {
      if (!live) return;
      if (state.state !== "available" || !state.capabilities.methods?.includes("fleet.summary")) {
        wait(false);
        return;
      }
      window.addEventListener("focus", load);
      void load();
    });
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, [client, online]);
  const ids = bots?.map((b) => b.botId).join(",");
  useEffect(() => {
    if (ids === undefined || !online || !client) return;
    const stop = new AbortController();
    let timer: number;
    function listen() {
      void client!
        .subscribe(ids!.split(",").filter(Boolean), stop.signal, () => refresh.current())
        .catch(() => {})
        .then(() => {
          if (!stop.signal.aborted) {
            fail(true);
            timer = window.setTimeout(listen, 4000);
          }
        });
    }
    listen();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [ids, online, client]);
  const working = bots?.some((b) => b.active.length);
  useEffect(() => {
    if (!working || !online) return;
    const timer = setInterval(() => refresh.current(), 1500);
    return () => clearInterval(timer);
  }, [working, online]);
  useEffect(() => {
    if (!bots) return;
    function key(e: KeyboardEvent) {
      if (
        !e.repeat &&
        !e.isComposing &&
        switchBotsKey(e) &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        toggle(true);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [bots !== undefined]);
  useEffect(() => {
    if (!bots || w?.kind !== "bot") return;
    if (selected) botPreference(base, "", selected.botId);
  }, [base, selected?.botId]);
  const value =
    client && rows
      ? {
          bots: rows,
          client,
          base,
          selected,
          refresh: () => refresh.current(),
          open: () => toggle(true),
          stale: error || !online,
          online,
          regulatory,
          ...local,
        }
      : null;
  return (
    <Context.Provider value={value}>
      <Loading.Provider value={loading}>{children}</Loading.Provider>
      {show && value && <BotSwitcher close={() => toggle(false)} />}
    </Context.Provider>
  );
}
export function BotPage({ children, route }: { children: ReactNode; route: Route }) {
  const platform = useBots();
  const loading = useContext(Loading);
  const w = route.workspace;
  if (!w) return children;
  if (!platform && loading) return <Skeleton label="Loading bots" />;
  if (!platform)
    return (
      <p role="status">
        Bot workspace unavailable. <a href="#/chat">Open console chat</a>
      </p>
    );
  if (w.kind === "fleet") return <FleetOverview />;
  const bot = platform.selected;
  if (!bot) return <a href="#/fleet">Bot unavailable · Return to Fleet</a>;
  return (
    <BotWorkspace
      studioRoute={route.studio}
      key={JSON.stringify([platform.base, bot.botId])}
      bot={bot}
      tab={w.tab}
      thread={w.thread}
    />
  );
}
