export const BOT_API_VERSION = "vanta.bots/v1";
export const BOT_METHODS_V1 = [
  "bots.list",
  "bots.get",
  "bots.create",
  "bots.update",
  "bots.pause",
  "bots.resume",
  "bots.archive",
  "bots.restore",
] as const;
export type BotMethod = (typeof BOT_METHODS_V1)[number];
export const botCapabilities = {
  apiVersion: BOT_API_VERSION,
  features: { profiles: true },
  methods: BOT_METHODS_V1,
  defaultBotId: "primary",
};
