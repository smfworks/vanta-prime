import { randomUUID } from "node:crypto";
import { avatarPixels, BotError, type AgentProfileStore } from "@vanta-prime/agents";

// Accept only a fixed 64 x 64 RGBA raster. No encoded file, metadata or scripts.
export function uploadAvatar(
  store: AgentProfileStore,
  botId: string,
  pixels: unknown,
  expectedRevision: unknown
) {
  if (!avatarPixels.safeParse(pixels).success)
    throw new BotError("BOT_INVALID", "Expected a 64 × 64 raster.");
  return store.bots.atomic(() => {
    const assetId = randomUUID();
    store.bindings.save(botId, "avatar", "current", { assetId, pixels });
    return store.bots.update({
      botId,
      expectedRevision,
      patch: { identity: { avatar: { kind: "image", assetId } } },
    });
  });
}
