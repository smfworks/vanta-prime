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
  chat: <IconChat className="h-5 w-5" />,
  activity: <IconPulse className="h-5 w-5" />,
  automate: <IconClock className="h-5 w-5" />,
  library: <IconBook className="h-5 w-5" />,
  settings: <IconSliders className="h-5 w-5" />,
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
};

export function areaIcon(id: AreaId): ReactNode {
  return AREA_ICONS[id];
}

export function viewIcon(id: ViewId): ReactNode {
  return VIEW_ICONS[id];
}
