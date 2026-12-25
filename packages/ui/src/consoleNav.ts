export type AreaId = "chat" | "activity" | "automate" | "library" | "settings";

/** Every operator panel. Each one must be reachable from exactly one view. */
export type PanelId =
  | "sessions"
  | "stream"
  | "approvals"
  | "audit"
  | "improve"
  | "observe"
  | "snapshots"
  | "scheduler"
  | "history"
  | "workflows"
  | "persistent"
  | "subagents"
  | "sources"
  | "skills"
  | "indexes"
  | "plugins"
  | "agents"
  | "capabilities"
  | "providers"
  | "channels"
  | "connection"
  | "desk";

export type ViewId =
  | "conversation"
  | "approvals"
  | "audit"
  | "improve"
  | "observability"
  | "snapshots"
  | "schedules"
  | "workflows"
  | "persistent"
  | "subagents"
  | "sources"
  | "skills"
  | "indexes"
  | "plugins"
  | "agents"
  | "capabilities"
  | "providers"
  | "channels"
  | "connection"
  | "desk";

export interface ConsoleView {
  id: ViewId;
  label: string;
  panels: readonly PanelId[];
}

export interface ConsoleArea {
  id: AreaId;
  label: string;
  /** The first view is the area's default. */
  views: readonly [ConsoleView, ...ConsoleView[]];
}

export const CONSOLE_AREAS: readonly ConsoleArea[] = [
  {
    id: "chat",
    label: "Chat",
    views: [{ id: "conversation", label: "Conversation", panels: ["sessions", "stream"] }],
  },
  {
    id: "activity",
    label: "Activity",
    views: [
      { id: "approvals", label: "Approvals", panels: ["approvals"] },
      { id: "audit", label: "Audit", panels: ["audit"] },
      { id: "improve", label: "Improvements", panels: ["improve"] },
      { id: "observability", label: "Traces", panels: ["observe"] },
      { id: "snapshots", label: "Recovery", panels: ["snapshots"] },
      { id: "desk", label: "Desk", panels: ["desk"] },
    ],
  },
  {
    id: "automate",
    label: "Automate",
    views: [
      { id: "schedules", label: "Schedules", panels: ["scheduler", "history"] },
      { id: "workflows", label: "Workflows & VCS", panels: ["workflows"] },
      { id: "persistent", label: "Persistent run", panels: ["persistent"] },
      { id: "subagents", label: "Subagents", panels: ["subagents"] },
    ],
  },
  {
    id: "library",
    label: "Library",
    views: [
      { id: "sources", label: "Sources", panels: ["sources"] },
      { id: "skills", label: "Skills", panels: ["skills"] },
      { id: "indexes", label: "Signed index", panels: ["indexes"] },
      { id: "plugins", label: "Plugins", panels: ["plugins"] },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    views: [
      { id: "capabilities", label: "Permissions", panels: ["capabilities"] },
      { id: "providers", label: "Providers & media", panels: ["providers"] },
      { id: "agents", label: "Agents & routing", panels: ["agents"] },
      { id: "channels", label: "Channels", panels: ["channels"] },
      { id: "connection", label: "Connection", panels: ["connection"] },
    ],
  },
];

export function areaById(id: string): ConsoleArea | undefined {
  return CONSOLE_AREAS.find((area) => area.id === id);
}

export function viewById(areaId: string, viewId: string): ConsoleView | undefined {
  return areaById(areaId)?.views.find((view) => view.id === viewId);
}

export interface NavCounts {
  approvals: number;
  sources: number;
  jobs: number;
  capabilities: number;
}

export interface NavBadge {
  count: number;
  /** Spoken and hover text, for example "2 pending approvals". */
  label: string;
  tone: "neutral" | "attention";
}

function badge(
  count: number,
  singular: string,
  plural: string,
  tone: NavBadge["tone"] = "neutral"
): NavBadge | null {
  if (count <= 0) return null;
  return { count, label: `${count} ${count === 1 ? singular : plural}`, tone };
}

export function areaBadge(id: AreaId, counts: NavCounts): NavBadge | null {
  switch (id) {
    case "chat":
      return null;
    case "activity":
      return badge(counts.approvals, "pending approval", "pending approvals", "attention");
    case "automate":
      return badge(counts.jobs, "scheduled job", "scheduled jobs");
    case "library":
      return badge(counts.sources, "validated source", "validated sources");
    case "settings":
      return badge(counts.capabilities, "capability on", "capabilities on");
    default: {
      const exhaustive: never = id;
      return exhaustive;
    }
  }
}

export function viewBadge(id: ViewId, counts: NavCounts): NavBadge | null {
  if (id === "approvals") return areaBadge("activity", counts);
  if (id === "schedules") return areaBadge("automate", counts);
  if (id === "sources") return areaBadge("library", counts);
  if (id === "capabilities") return areaBadge("settings", counts);
  return null;
}

export const botTabs = [
  "overview",
  "chat",
  "skills",
  "automations",
  "workflows",
  "memory",
  "activity",
] as const;
export type BotTab = (typeof botTabs)[number];
