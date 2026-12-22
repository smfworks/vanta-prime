import { matchingPreset, type PosturePresetLike } from "./capabilityGroups.js";
import type { ToolStep, ToolStepState } from "./chatStore.js";
import type { SettingsShape, TurnUsageShape } from "./types.js";

/** Verb and the argument that best identifies the target, per built-in tool. */
const TOOL_PHRASES: Record<string, { verb: string; target?: string }> = {
  fs_read: { verb: "Read", target: "path" },
  fs_write: { verb: "Write", target: "path" },
  fs_delete: { verb: "Delete", target: "path" },
  shell_exec: { verb: "Run", target: "command" },
  web_fetch: { verb: "Fetch", target: "url" },
  browser_navigate: { verb: "Open", target: "url" },
  browser_click: { verb: "Click", target: "selector" },
  browser_type: { verb: "Type into", target: "selector" },
  browser_page_text: { verb: "Read the page" },
  browser_screenshot: { verb: "Take a screenshot" },
  memory_write: { verb: "Save a memory note" },
  media_generate: { verb: "Generate media" },
  subagent_spawn: { verb: "Start subagent", target: "role" },
  skill_list: { verb: "List skills" },
  skill_load: { verb: "Load skill", target: "name" },
  skill_resource_read: { verb: "Read skill file", target: "path" },
  skill_write: { verb: "Write skill", target: "name" },
  cron_create: { verb: "Create schedule", target: "name" },
  cron_delete: { verb: "Delete schedule", target: "name" },
};

export function toolPhrase(step: Pick<ToolStep, "toolName" | "args">): {
  verb: string;
  target: string;
} {
  const known = TOOL_PHRASES[step.toolName];
  const value = known?.target ? step.args[known.target] : undefined;
  return {
    verb: known?.verb ?? step.toolName,
    target: typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "",
  };
}

export const STEP_LABELS: Record<ToolStepState, string> = {
  running: "running",
  waiting: "waiting for approval",
  completed: "allowed",
  failed: "failed",
  blocked: "blocked",
  cancelled: "cancelled",
};

export function stepStatus(step: Pick<ToolStep, "state" | "approved">): string {
  return step.state === "completed" && step.approved ? "approved" : STEP_LABELS[step.state];
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Time spent executing, which leaves out waiting for a person. */
export function stepDuration(step: ToolStep): string {
  if (step.endedAt === undefined || step.executedAt === undefined) return "";
  return formatDuration(step.endedAt - step.executedAt);
}

export function totalTokens(usage: TurnUsageShape | undefined): number {
  if (!usage) return 0;
  return usage.totalTokens ?? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
}

export function formatTokens(usage: TurnUsageShape | undefined): string {
  const total = totalTokens(usage);
  if (total <= 0) return "";
  return `${usage?.estimated ? "about " : ""}${total.toLocaleString("en-US")} tokens`;
}

/** For example "Observer · 1 capability on". Unmatched settings are "Custom". */
export function postureLabel(
  settings: SettingsShape | null,
  presets: readonly PosturePresetLike[]
): string {
  if (!settings) return "Permissions";
  const count = Object.values(settings.capabilities).filter((value) => value.enabled).length;
  const label = matchingPreset(settings, presets)?.label ?? "Custom";
  return `${label} · ${count} ${count === 1 ? "capability" : "capabilities"} on`;
}

export function hasVisionProvider(settings: SettingsShape | null): boolean {
  return (settings?.providers?.entries ?? []).some((entry) => entry.roles?.includes("vision"));
}

export interface Suggestion {
  text: string;
  /** Capability the task needs. Omitted when it needs none. */
  capability?: { key: string; label: string };
}

export const SUGGESTIONS: readonly Suggestion[] = [
  { text: "Explain what you can help me with" },
  { text: "Draft a short project status update" },
  {
    text: "Summarize README.md in this workspace",
    capability: { key: "filesystem.readWorkspace", label: "Read workspace files" },
  },
];
