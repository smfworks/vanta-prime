import type { ReactNode } from "react";
import type { AreaId, ViewId } from "../consoleNav.js";
import {
  IconAlert,
  IconBolt,
  IconBook,
  IconBranch,
  IconCalendar,
  IconChart,
  IconChat,
  IconClock,
  IconDatabase,
  IconFolder,
  IconGlobe,
  IconKey,
  IconLock,
  IconNodes,
  IconPlug,
  IconPulse,
  IconRepeat,
  IconSend,
  IconServer,
  IconShield,
  IconSliders,
  IconSparkles,
  IconUsers,
} from "./icons.js";

const AREA_ICONS: Record<AreaId, ReactNode> = {
  chat: <IconChat className="size-5 shrink-0" />,
  activity: <IconPulse className="size-5 shrink-0" />,
  automate: <IconClock className="size-5 shrink-0" />,
  library: <IconBook className="size-5 shrink-0" />,
  settings: <IconSliders className="size-5 shrink-0" />,
};

const VIEW_ICONS: Record<ViewId, ReactNode> = {
  conversation: <IconChat />,
  approvals: <IconAlert />,
  audit: <IconLock />,
  improve: <IconBolt />,
  observability: <IconChart />,
  snapshots: <IconFolder />,
  schedules: <IconCalendar />,
  workflows: <IconBranch />,
  persistent: <IconRepeat />,
  subagents: <IconNodes />,
  sources: <IconDatabase />,
  skills: <IconSparkles />,
  indexes: <IconKey />,
  plugins: <IconPlug />,
  agents: <IconUsers />,
  capabilities: <IconShield />,
  providers: <IconServer />,
  channels: <IconSend />,
  connection: <IconGlobe />,
  desk: <IconServer />,
};

export function areaIcon(id: AreaId): ReactNode {
  return AREA_ICONS[id];
}

export function viewIcon(id: ViewId): ReactNode {
  return VIEW_ICONS[id];
}
