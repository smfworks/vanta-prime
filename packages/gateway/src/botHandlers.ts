import { executionMethods } from "./botApi.js";
import type { BotResources } from "./botResources.js";
import { BotError, AgentIdSchema, type BotRegistry } from "@vanta-prime/agents";
import type { BotMethod } from "./botApi.js";

export function botHandlers(bots: BotRegistry, resources?: BotResources) {
  const profiles = {
    "bots.list": (p) => {
      if (
        Object.keys(p).some((k) => k !== "includeArchived") ||
        (p.includeArchived !== undefined && typeof p.includeArchived !== "boolean")
      ) {
        throw new BotError("BOT_INVALID", "Expected includeArchived boolean.");
      }
      return { bots: bots.list(p.includeArchived) };
    },
    "bots.get": (p) => bots.get(AgentIdSchema.parse(p.botId)),
    "bots.create": (p) => bots.create(p),
    "bots.update": (p) => bots.update(p),
    "bots.pause": (p) => bots.transition("pause", p),
    "bots.resume": (p) => bots.transition("resume", p),
    "bots.archive": (p) => bots.transition("archive", p),
    "bots.restore": (p) => bots.transition("restore", p),
  } satisfies Record<BotMethod, (params: Record<string, unknown>) => unknown>;
  return {
    ...profiles,
    ...(resources
      ? Object.fromEntries(
          executionMethods.map((method) => [
            method,
            (p: Record<string, unknown>) => resources.handle(method, p),
          ])
        )
      : {}),
  };
}
