import { botTabs, type BotTab } from "./consoleNav.js";
export type Workspace =
  { kind: "fleet" } | { kind: "bot"; botId: string; tab: BotTab; thread?: string };
export function workspacePath(
  parts: string[],
  valid: (s: string) => boolean
): Workspace | undefined {
  const [area, botId, tab = "overview", id] = parts;
  if (area === "fleet") return { kind: "fleet" };
  if (area !== "bots" || !botId || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(botId)) return;
  const view = botTabs.find((t) => t === tab) ?? "overview";
  let thread = "";
  try {
    thread = decodeURIComponent(id ?? "");
  } catch {}
  return { kind: "bot", botId, tab: view, ...(view === "chat" && valid(thread) ? { thread } : {}) };
}
export function botHref(id: string, tab: BotTab = "overview", thread?: string) {
  return (
    "#/bots/" +
    id +
    (tab === "overview" ? "" : "/" + tab) +
    (tab === "chat" && thread ? "/" + encodeURIComponent(thread) : "")
  );
}
