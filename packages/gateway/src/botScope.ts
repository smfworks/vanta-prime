import { BotError, type AgentProfileStore } from "@vanta-prime/agents";

export function resolveBotScope(store: AgentProfileStore, id: unknown) {
  if (typeof id !== "string")
    throw new BotError("BOT_INVALID", "Expected bot ID.");
  const { agent, metadata } = store.bots.get(id);
  if (metadata.status === "archived")
    throw new BotError("BOT_ARCHIVED", "Bot archived.");
  if (!agent.enabled || metadata.status !== "active")
    throw new BotError("BOT_PAUSED", "Bot paused.");
  return agent;
}
