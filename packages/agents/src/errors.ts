export const AGENT_NOT_FOUND = "AGENT_NOT_FOUND";
export const AGENT_DISABLED = "AGENT_DISABLED";
export const NO_MATCHING_ROUTE = "NO_MATCHING_ROUTE";
export const AGENT_CAPABILITY_DENIED = "AGENT_CAPABILITY_DENIED";
export const AGENT_WORKSPACE_VIOLATION = "AGENT_WORKSPACE_VIOLATION";
export const AGENT_SKILL_DENIED = "AGENT_SKILL_DENIED";
export const AGENT_PROFILE_INVALID = "AGENT_PROFILE_INVALID";
export const AGENT_PROFILE_EXISTS = "AGENT_PROFILE_EXISTS";
export const AGENT_ROUTE_INVALID = "AGENT_ROUTE_INVALID";
export const AGENT_WORKSPACE_OVERLAP = "AGENT_WORKSPACE_OVERLAP";

export const AGENT_PROFILE_CREATED = "AGENT_PROFILE_CREATED";
export const AGENT_PROFILE_UPDATED = "AGENT_PROFILE_UPDATED";
export const AGENT_PROFILE_DELETED = "AGENT_PROFILE_DELETED";
export const AGENT_PROFILE_ENABLED = "AGENT_PROFILE_ENABLED";
export const AGENT_PROFILE_DISABLED = "AGENT_PROFILE_DISABLED";
export const AGENT_ROUTE_SET = "AGENT_ROUTE_SET";
export const AGENT_ROUTE_RESOLVED = "AGENT_ROUTE_RESOLVED";

export class AgentError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AgentError";
    this.code = code;
  }
}

export function isAgentError(value: unknown): value is AgentError {
  return value instanceof AgentError;
}
