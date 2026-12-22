import {
  NO_MATCHING_ROUTE,
  isAgentError,
  type AgentMessage,
  type AgentProfile,
  type AgentProfileStore,
  type AgentRouter,
} from "@vanta-prime/agents";
import {
  agentContextFromProfile,
  type AgentContext,
} from "@vanta-prime/runtime";

export const SYSTEM_AGENT_IDS = ["primary", "cron"] as const;

export function ensureSystemAgentProfiles(
  store: AgentProfileStore,
  workspaceRoot: string
): void {
  store.ensureSystemProfile("primary", workspaceRoot);
  store.ensureSystemProfile("cron", workspaceRoot);
}

export function peerWorkspaceRoots(
  store: AgentProfileStore,
  agentId: string
): string[] {
  return store
    .list()
    .filter((profile) => profile.id !== agentId)
    .filter((profile) => !(SYSTEM_AGENT_IDS as readonly string[]).includes(profile.id))
    .map((profile) => profile.workspaceRoot);
}

export function contextForProfile(input: {
  store: AgentProfileStore;
  profile: AgentProfile;
  backendWorkspaceRoot: string;
  relay?: AgentContext["relay"];
}): AgentContext {
  const isolate = !(SYSTEM_AGENT_IDS as readonly string[]).includes(input.profile.id);
  return agentContextFromProfile({
    profile: input.profile,
    backendWorkspaceRoot: input.backendWorkspaceRoot,
    peerWorkspaceRoots: peerWorkspaceRoots(input.store, input.profile.id),
    relay: input.relay,
    isolate,
  });
}

export function resolvePromptAgent(input: {
  store: AgentProfileStore;
  router: AgentRouter;
  workspaceRoot: string;
  origin: string;
  agentId?: string;
  topic?: string;
  intent?: string;
  text?: string;
  channelId?: string;
}): AgentProfile {
  if (
    input.agentId &&
    input.store.get(input.agentId) &&
    !(SYSTEM_AGENT_IDS as readonly string[]).includes(input.agentId)
  ) {
    return input.store.require(input.agentId);
  }
  try {
    return input.router.resolve({
      origin: input.origin,
      topic: input.topic,
      intent: input.intent,
      text: input.text,
      channelId: input.channelId,
    }).profile;
  } catch (err: unknown) {
    if (isAgentError(err) && err.code === NO_MATCHING_ROUTE) {
      return input.store.require("primary");
    }
    throw err;
  }
}

export function relayPromptFor(message: AgentMessage): string {
  const payload =
    typeof message.payload === "string"
      ? message.payload
      : JSON.stringify(message.payload);
  return [
    `Relayed message ${message.id} from ${message.origin}.`,
    `correlationId=${message.correlationId}`,
    payload,
  ].join("\n");
}
