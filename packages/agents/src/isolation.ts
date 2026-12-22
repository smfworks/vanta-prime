import path from "node:path";
import {
  ALWAYS_APPROVAL_CAPABILITIES,
  effectiveMode,
  isChannelOrigin,
  resolveRealPath,
  type AuditLog,
  type CapabilityKey,
  type EffectiveMode,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import {
  AGENT_CAPABILITY_DENIED,
  AGENT_DISABLED,
  AGENT_SKILL_DENIED,
  AGENT_WORKSPACE_VIOLATION,
  AgentError,
} from "./errors.js";
import { canonicalizeExisting, isWithinRoot } from "./paths.js";
import type { AgentProfile } from "./schema.js";

export interface IsolationAuditContext {
  audit?: AuditLog;
  sessionId?: string;
}

export interface AgentCapabilityOptions extends IsolationAuditContext {
  origin?: string;
  channelCapabilities?: readonly CapabilityKey[];
}

export interface AgentCapabilityVerdict {
  allowed: boolean;
  mode: EffectiveMode;
  code?: string;
  reason?: string;
}

export interface WorkspaceAssertOptions extends IsolationAuditContext {
  peerWorkspaceRoots?: readonly string[];
}

function auditIsolation(
  ctx: IsolationAuditContext | undefined,
  profile: AgentProfile,
  toolName: string,
  code: string,
  reason: string
): void {
  ctx?.audit?.append({
    sessionId: ctx.sessionId ?? "agents",
    agentId: profile.id,
    toolName,
    hookId: "agents.isolation",
    outcome: "block",
    code,
    reason,
  });
}

function stricterMode(left: EffectiveMode, right: EffectiveMode): EffectiveMode {
  if (left === "deny" || right === "deny") return "deny";
  if (left === "ask" || right === "ask") return "ask";
  return "allow";
}

/**
 * Effective grant is the intersection of global policy, the agent profile,
 * and (when present) the channel origin grant. An agent can never escalate.
 */
export function evaluateAgentCapability(
  globalPolicy: VantaSecuritySettings,
  agentProfile: AgentProfile,
  capability: CapabilityKey,
  _args: Record<string, unknown>,
  options: AgentCapabilityOptions = {}
): AgentCapabilityVerdict {
  if (!agentProfile.enabled) {
    const reason = `Agent '${agentProfile.id}' is disabled.`;
    auditIsolation(options, agentProfile, "agents.capability", AGENT_DISABLED, reason);
    return { allowed: false, mode: "deny", code: AGENT_DISABLED, reason };
  }

  const globalMode = effectiveMode(globalPolicy, capability);
  const agentGrant = agentProfile.capabilities[capability];
  const agentMode: EffectiveMode = agentGrant?.enabled
    ? (agentGrant.approval ?? "ask")
    : "deny";

  let channelMode: EffectiveMode = "allow";
  if (isChannelOrigin(options.origin)) {
    const granted = new Set(options.channelCapabilities ?? []);
    channelMode = granted.has(capability) ? "allow" : "deny";
  }

  let mode = stricterMode(stricterMode(globalMode, agentMode), channelMode);
  if (mode !== "deny" && ALWAYS_APPROVAL_CAPABILITIES.includes(capability)) {
    mode = "ask";
  }

  if (mode === "deny") {
    const reason = `Agent '${agentProfile.id}' is not granted capability '${capability}'. Effective grants are the intersection of global policy, the agent profile, and any channel origin grant.`;
    auditIsolation(
      options,
      agentProfile,
      "agents.capability",
      AGENT_CAPABILITY_DENIED,
      reason
    );
    return {
      allowed: false,
      mode: "deny",
      code: AGENT_CAPABILITY_DENIED,
      reason,
    };
  }

  return { allowed: true, mode };
}

export function assertAgentWorkspacePath(
  agentProfile: AgentProfile,
  targetPath: string,
  options: WorkspaceAssertOptions = {}
): string {
  const root = canonicalizeExisting(agentProfile.workspaceRoot);
  const candidate = path.isAbsolute(targetPath)
    ? targetPath
    : path.join(root, targetPath);

  let resolved: string;
  try {
    resolved = resolveRealPath(candidate);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : "Unable to resolve path";
    auditIsolation(
      options,
      agentProfile,
      "agents.workspace",
      AGENT_WORKSPACE_VIOLATION,
      reason
    );
    throw new AgentError(AGENT_WORKSPACE_VIOLATION, reason);
  }

  const insideOwn = isWithinRoot(root, resolved) || resolved === root;
  const insidePeer = (options.peerWorkspaceRoots ?? []).some((peer) => {
    const peerRoot = canonicalizeExisting(peer);
    return resolved === peerRoot || isWithinRoot(peerRoot, resolved);
  });

  if (!insideOwn || insidePeer) {
    const reason = `Agent '${agentProfile.id}' cannot access path '${targetPath}' outside its isolated workspace.`;
    auditIsolation(
      options,
      agentProfile,
      "agents.workspace",
      AGENT_WORKSPACE_VIOLATION,
      reason
    );
    throw new AgentError(AGENT_WORKSPACE_VIOLATION, reason);
  }

  return resolved;
}

export function assertAgentSkill(
  agentProfile: AgentProfile,
  skillId: string,
  options: IsolationAuditContext = {}
): string {
  if (!agentProfile.enabled) {
    const reason = `Agent '${agentProfile.id}' is disabled.`;
    auditIsolation(options, agentProfile, "agents.skill", AGENT_DISABLED, reason);
    throw new AgentError(AGENT_DISABLED, reason);
  }
  if (!agentProfile.skills.includes(skillId)) {
    const reason = `Agent '${agentProfile.id}' is not allowed to load skill '${skillId}'.`;
    auditIsolation(options, agentProfile, "agents.skill", AGENT_SKILL_DENIED, reason);
    throw new AgentError(AGENT_SKILL_DENIED, reason);
  }
  return skillId;
}
