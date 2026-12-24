import type { AgentContext } from "./agentContext.js";
export function botModelRouting(
  context: AgentContext,
  botId: string,
  defaultModel: string,
  providerId: string
) {
  const { profile } = context;
  if (
    !botId ||
    botId !== profile.id ||
    context.agentId !== botId ||
    !profile.enabled ||
    !context.isolate
  )
    throw new Error("Invalid bot context");
  if (profile.model?.providerId && profile.model.providerId !== providerId)
    throw new Error("Provider unavailable");
  return profile.model?.modelId ?? defaultModel;
}
