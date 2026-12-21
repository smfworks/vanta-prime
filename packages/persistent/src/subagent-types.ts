export type SubagentIsolation = "in-process-restricted" | "docker";

export type SubagentRunState =
  | "queued"
  | "running"
  | "completed"
  | "killed"
  | "budget_exceeded"
  | "failed";

export type SubagentBudgetReason =
  | "max_rounds"
  | "max_wall_clock"
  | "max_tokens"
  | "max_tool_calls";

export interface SubagentBudget {
  maxRounds: number;
  maxWallClockMs: number;
  maxTotalTokens: number;
  maxToolCalls: number;
}

export interface SubagentUsage {
  rounds: number;
  activeMs: number;
  tokens: number;
  toolCalls: number;
}

export interface SubagentSpec {
  id?: string;
  name: string;
  role: string;
  parentSessionId: string;
  parentRunId?: string;
  prompt: string;
  allowedCapabilities: string[];
  allowedTools: string[];
  isolation: SubagentIsolation;
  budget: SubagentBudget;
  origin?: string;
  depth?: number;
}

export interface SubagentRunRecord {
  version: 1;
  id: string;
  name: string;
  role: string;
  parentSessionId: string;
  parentRunId?: string;
  prompt: string;
  allowedCapabilities: string[];
  allowedTools: string[];
  isolation: SubagentIsolation;
  budget: SubagentBudget;
  state: SubagentRunState;
  usage: SubagentUsage;
  containerId?: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  summary?: string;
  error?: string;
  killReason?: string;
  origin: "subagent";
  depth: 1;
}

export const SUBAGENT_ID_PATTERN = /^sa_[0-9a-f]{12}$/;
export const SUBAGENT_NAME_MAX = 64;
export const SUBAGENT_ROLE_MAX = 64;
export const SUBAGENT_PROMPT_MAX = 8_000;
export const SUBAGENT_SUMMARY_MAX = 2_000;
export const SUBAGENT_DEPTH_CAP = 1;

export const DEFAULT_SUBAGENT_BUDGET: SubagentBudget = {
  maxRounds: 4,
  maxWallClockMs: 30_000,
  maxTotalTokens: 1_024,
  maxToolCalls: 8,
};

export const FORBIDDEN_SUBAGENT_CAPABILITIES = [
  "subagents.spawn",
  "skills.selfModify",
  "scheduler.cronWrite",
  "channels.externalSend",
  "acp.remoteTransport",
] as const;

export const FORBIDDEN_SUBAGENT_TOOLS = [
  "subagent_spawn",
  "persistent_finish",
  "persistent_pause",
  "persistent_status",
  "persistent_wait",
  "persistent_consult_specialists",
  "skill_write",
  "cron_create",
  "cron_delete",
  "memory_write",
] as const;

export const READ_ONLY_SUBAGENT_TOOLS = [
  "fs_read",
  "fs_list",
  "fs_search",
  "memory_search",
  "skill_list",
  "skill_load",
  "skill_resource_read",
] as const;

export const MUTATING_SUBAGENT_TOOLS = [
  "fs_write",
  "fs_delete",
  "shell_exec",
  "web_fetch",
] as const;

export const SHELL_SUBAGENT_TOOLS = ["shell_exec"] as const;

export function emptySubagentUsage(): SubagentUsage {
  return { rounds: 0, activeMs: 0, tokens: 0, toolCalls: 0 };
}

export function isSubagentRunState(value: unknown): value is SubagentRunState {
  return (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "killed" ||
    value === "budget_exceeded" ||
    value === "failed"
  );
}

export function isTerminalSubagentState(state: SubagentRunState): boolean {
  switch (state) {
    case "completed":
    case "killed":
    case "budget_exceeded":
    case "failed":
      return true;
    case "queued":
    case "running":
      return false;
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}
