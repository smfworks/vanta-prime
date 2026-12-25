import { CONSOLE_AREAS, type AreaId, type ViewId } from "./consoleNav.js";
import { areaHref, formatRoute } from "./router.js";

export type CommandGroup = "Go to" | "Chats" | "Permission presets" | "Theme" | "Actions";

/** The order in which groups appear when nothing is typed. */
export const COMMAND_GROUPS: readonly CommandGroup[] = [
  "Actions",
  "Go to",
  "Chats",
  "Permission presets",
  "Theme",
];

export interface Command {
  id: string;
  group: CommandGroup;
  label: string;
  /** Short context shown beside the label, such as the area a view belongs to. */
  hint?: string;
  /** Extra words that should find this command. */
  keywords?: string;
  /** Shown for reference. The palette does not bind it. */
  shortcut?: string;
  /** Marks the choice already in effect. */
  current?: boolean;
  /** Anything risky must open a confirmation here, never act directly. */
  run: () => void;
}

/** Other words people use for a view, so search finds it either way. */
const VIEW_KEYWORDS: Partial<Record<ViewId, string>> = {
  conversation: "messages prompt home",
  approvals: "requests pending inbox",
  audit: "log events chain history",
  improve: "lessons evidence rai",
  observability: "observability timeline spans tokens cost",
  snapshots: "snapshots restore undo rollback",
  schedules: "cron jobs timer",
  workflows: "vcs worktrees yaml",
  persistent: "long running background",
  subagents: "children workers",
  sources: "documents evidence citations",
  skills: "skill.md",
  indexes: "signed index trusted keys import signature",
  plugins: "extensions",
  agents: "routing rules profiles",
  capabilities: "capabilities presets posture policy",
  providers: "models media health api",
  channels: "webhooks delivery",
  connection: "gateway appearance theme version",
  desk: "desktop screen observe computer approvals audit",
};

const AREA_KEYS: Record<string, AreaId> = {
  c: "chat",
  a: "activity",
  u: "automate",
  l: "library",
  s: "settings",
};

/** One command per view, so the palette can never miss one. */
export function navigationCommands(go: (hash: string) => void, sessionId?: string): Command[] {
  return CONSOLE_AREAS.flatMap((area) =>
    area.views.map((view, index): Command => {
      const key = Object.keys(AREA_KEYS).find((item) => AREA_KEYS[item] === area.id)!;
      const hash =
        area.id === "chat"
          ? areaHref("chat", sessionId)
          : formatRoute({ area: area.id, view: view.id });
      return {
        id: `go:${area.id}/${view.id}`,
        group: "Go to",
        label: area.id === "chat" ? "Chat" : view.label,
        hint: area.id === "chat" ? undefined : area.label,
        keywords: VIEW_KEYWORDS[view.id],
        shortcut: index === 0 ? `G ${key.toUpperCase()}` : undefined,
        run: () => go(hash),
      };
    })
  );
}

const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** Every letter of the word, in order, starting where a word starts. */
function fuzzyMatch(text: string, word: string): boolean {
  for (let start = text.indexOf(word[0]!); start >= 0; start = text.indexOf(word[0]!, start + 1)) {
    if (start > 0 && /[a-z0-9]/.test(text[start - 1]!)) continue;
    let at = start;
    let matched = 1;
    while (matched < word.length && at >= 0) {
      at = text.indexOf(word[matched]!, at + 1);
      if (at >= 0) matched += 1;
    }
    if (matched === word.length) return true;
  }
  return false;
}

/** Higher is better, and 0 means no match. Every typed word must match something. */
export function scoreCommand(command: Command, query: string): number {
  const needle = normalize(query);
  if (!needle) return 1;
  const label = normalize(command.label);
  if (label === needle) return 100;
  if (label.startsWith(needle)) return 90;
  const context = normalize(`${command.hint ?? ""} ${command.group} ${command.keywords ?? ""}`);
  let score = 80;
  for (const word of needle.split(" ")) {
    const inLabel = label.split(/[^a-z0-9.]+/).some((part) => part.startsWith(word));
    const inContext = context.split(" ").some((part) => part.startsWith(word));
    if (inLabel) continue;
    if (inContext) score = Math.min(score, 60);
    else if (label.includes(word)) score = Math.min(score, 50);
    else if (word.length > 1 && fuzzyMatch(label, word)) score = Math.min(score, 30);
    else return 0;
  }
  return score;
}

export interface CommandSection {
  group: CommandGroup;
  commands: Command[];
}

/** Chats can be numerous, so only the newest show until something is typed. */
const RECENT_CHATS = 6;

/**
 * Matching commands, grouped. While searching, the group holding the best match
 * comes first, so Enter runs the most likely one.
 */
export function filterCommands(commands: readonly Command[], query: string): CommandSection[] {
  const searching = normalize(query) !== "";
  const sections = COMMAND_GROUPS.map((group) => {
    const scored = commands
      .filter((command) => command.group === group)
      .map((command) => ({ command, score: scoreCommand(command, query) }))
      .filter((item) => item.score > 0);
    if (searching) scored.sort((a, b) => b.score - a.score);
    return {
      group,
      best: scored[0]?.score ?? 0,
      commands: scored
        .map((item) => item.command)
        .slice(0, !searching && group === "Chats" ? RECENT_CHATS : undefined),
    };
  }).filter((section) => section.commands.length > 0);
  if (searching) sections.sort((a, b) => b.best - a.best);
  return sections.map(({ group, commands: found }) => ({ group, commands: found }));
}

/* Shortcuts --------------------------------------------------------------- */

export type ShortcutAction =
  | { type: "palette" }
  | { type: "new-chat" }
  | { type: "focus-composer" }
  | { type: "help" }
  | { type: "go"; area: AreaId }
  | { type: "move"; step: 1 | -1 };

/** Listed in the help dialog. There is deliberately no shortcut that approves. */
export function shortcutHelp(
  modifier: string
): ReadonlyArray<{ title: string; items: ReadonlyArray<{ keys: string[]; label: string }> }> {
  return [
    {
      title: "Anywhere",
      items: [
        { keys: [modifier, "K"], label: "Open or close the command palette" },
        { keys: [modifier, "Shift", "O"], label: "New chat" },
        { keys: ["/"], label: "Write a message" },
        { keys: ["?"], label: "Show these shortcuts" },
      ],
    },
    {
      title: "Go to an area",
      items: Object.entries(AREA_KEYS).map(([key, area]) => ({
        keys: ["G", key.toUpperCase()],
        label: CONSOLE_AREAS.find((item) => item.id === area)!.label,
      })),
    },
    {
      title: "In Approvals and Audit",
      items: [
        { keys: ["J"], label: "Next item" },
        { keys: ["K"], label: "Previous item" },
      ],
    },
  ];
}

const TYPING_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** Whether keys pressed here belong to a field. Works on anything element-like. */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as {
    isContentEditable?: unknown;
    closest?: (selector: string) => unknown;
  };
  if (node.isContentEditable === true) return true;
  return typeof node.closest === "function" && Boolean(node.closest(TYPING_SELECTOR));
}

export function isModalOpen(root: Pick<ParentNode, "querySelector">): boolean {
  return root.querySelector('dialog[open], [role="dialog"]') !== null;
}

export interface KeyPress {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

export const CHORD_TIMEOUT_MS = 1_000;

/**
 * Turns key presses into actions. It remembers a pressed G for a moment, and
 * forgets it when the operator starts typing or a dialog opens.
 */
export function createShortcutMatcher(now: () => number = Date.now) {
  let chordAt: number | null = null;

  return function match(
    event: KeyPress,
    context: { typing: boolean; modalOpen: boolean }
  ): ShortcutAction | null {
    // Holding Shift for the next key must not cancel a chord.
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return null;
    const inChord = chordAt !== null && now() - chordAt <= CHORD_TIMEOUT_MS;
    chordAt = null;
    if (event.isComposing || event.altKey) return null;
    const key = event.key.toLowerCase();

    if (event.ctrlKey || event.metaKey) {
      if (event.repeat) return null;
      if (key === "k" && !event.shiftKey) return { type: "palette" };
      if (key === "o" && event.shiftKey && !context.modalOpen) return { type: "new-chat" };
      return null;
    }

    if (context.typing || context.modalOpen) return null;
    if (key === "j" || key === "k") return { type: "move", step: key === "j" ? 1 : -1 };
    if (event.repeat) return null;
    if (inChord && AREA_KEYS[key]) return { type: "go", area: AREA_KEYS[key] };
    if (key === "g") chordAt = now();
    if (key === "/") return { type: "focus-composer" };
    if (key === "?") return { type: "help" };
    return null;
  };
}

/** The item to focus next. Moving stops at both ends, and starts at the first item. */
export function nextListIndex(current: number, count: number, step: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return 0;
  return Math.max(0, Math.min(count - 1, current + step));
}

/** Items that J and K move through. Other views do not react to them. */
export const LIST_ITEMS: Partial<Record<ViewId, string>> = {
  approvals: "#approval-inbox [data-approval]",
  audit: "[data-audit-scroll] tbody tr",
};

export function modifierLabel(platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? "⌘" : "Ctrl";
}

export function switchBotsKey(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">
) {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "b";
}
