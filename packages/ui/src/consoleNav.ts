export type ConsoleSectionId =
  | "stream"
  | "sessions"
  | "capabilities"
  | "sources"
  | "skills"
  | "plugins"
  | "snapshots"
  | "scheduler"
  | "subagents"
  | "improve"
  | "workflows"
  | "audit";

export interface ConsoleSection {
  id: ConsoleSectionId;
  label: string;
  href: string;
}

export const CONSOLE_SECTIONS: readonly ConsoleSection[] = [
  { id: "stream", label: "Operator Stream", href: "#stream" },
  { id: "sessions", label: "Sessions", href: "#sessions" },
  { id: "capabilities", label: "Capabilities", href: "#capabilities" },
  { id: "sources", label: "Sources", href: "#sources" },
  { id: "skills", label: "Skills", href: "#skills" },
  { id: "plugins", label: "Plugins", href: "#plugins" },
  { id: "snapshots", label: "Snapshots", href: "#snapshots" },
  { id: "scheduler", label: "Schedules", href: "#scheduler" },
  { id: "subagents", label: "Subagents", href: "#subagents" },
  { id: "improve", label: "Improve", href: "#improve" },
  { id: "workflows", label: "Workflows & VCS", href: "#workflows" },
  { id: "audit", label: "Audit", href: "#audit" },
];

export function sectionById(id: string): ConsoleSection | undefined {
  return CONSOLE_SECTIONS.find((section) => section.id === id);
}

export function isConsoleSectionId(id: string): id is ConsoleSectionId {
  return CONSOLE_SECTIONS.some((section) => section.id === id);
}
