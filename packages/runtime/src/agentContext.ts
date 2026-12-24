import type { AgentProfile } from "@vanta-prime/agents";
import {
  CAPABILITY_KEYS,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";

export interface AgentRelayContext {
  senderOrigin: string;
  messageId?: string;
  correlationId?: string;
}

export interface AgentContext {
  botId?: string;
  agentId: string;
  workspaceRoot: string;
  backendWorkspaceRoot: string;
  allowedSkills: readonly string[];
  unrestrictedSkills: boolean;
  capabilities: AgentProfile["capabilities"];
  profile: AgentProfile;
  isolate: boolean;
  peerWorkspaceRoots: readonly string[];
  relay?: AgentRelayContext;
}

export function systemAgentContext(input: {
  agentId: string;
  workspaceRoot: string;
  settings: VantaSecuritySettings;
}): AgentContext {
  const capabilities = Object.fromEntries(
    CAPABILITY_KEYS.map((key) => [
      key,
      {
        enabled: true,
        approval: input.settings.capabilities[key]?.approval ?? "allow",
      },
    ])
  ) as AgentProfile["capabilities"];
  const now = "1970-01-01T00:00:00.000Z";
  const profile: AgentProfile = {
    id: input.agentId,
    name: input.agentId,
    description: "System execution context.",
    systemPrompt: "Execute the requested turn.",
    skills: [],
    capabilities,
    workspaceRoot: input.workspaceRoot,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  return {
    agentId: input.agentId,
    workspaceRoot: input.workspaceRoot,
    backendWorkspaceRoot: input.workspaceRoot,
    allowedSkills: [],
    unrestrictedSkills: true,
    capabilities,
    profile,
    isolate: false,
    peerWorkspaceRoots: [],
  };
}

export function agentContextFromProfile(input: {
  profile: AgentProfile;
  backendWorkspaceRoot: string;
  peerWorkspaceRoots: readonly string[];
  relay?: AgentRelayContext;
  isolate?: boolean;
}): AgentContext {
  const isolate =
    input.isolate ??
    input.profile.workspaceRoot !== input.backendWorkspaceRoot;
  return {
    agentId: input.profile.id,
    workspaceRoot: input.profile.workspaceRoot,
    backendWorkspaceRoot: input.backendWorkspaceRoot,
    allowedSkills: input.profile.skills,
    unrestrictedSkills: !isolate,
    capabilities: input.profile.capabilities,
    profile: input.profile,
    isolate,
    peerWorkspaceRoots: input.peerWorkspaceRoots,
    relay: input.relay,
  };
}

export function isPathCapability(capability: CapabilityKey | undefined): boolean {
  return (
    capability === "filesystem.readWorkspace" ||
    capability === "filesystem.writeWorkspace" ||
    capability === "filesystem.deleteWorkspace" ||
    capability === "shell.localExec"
  );
}
