import type { BotClient } from "./botClient.js";
export interface Run {
  family?: string;
  botId: string;
  sessionId: string;
  runId: string;
}
export interface Activity {
  family?: string;
  timestamp: number;
  status: string;
  reason?: string;
  sessionId: string;
  runId: string;
}
export interface Bot {
  approval?: boolean;
  botId: string;
  name: string;
  status: "active" | "paused" | "archived";
  createdAt: string;
  model?: string;
  identity: {
    role: string;
    tagline: string;
    tags: string[];
    accentColor: string;
    avatar: { glyph?: string;assetId?:string };
  };
  skills: number;
  workflows: number;
  automations: number;
  active: Run[];
  latest?: Activity;
  unread: boolean;
  lastViewed: number;
  capabilities: Record<string, { enabled: boolean; approval: string }>;
}
export async function fleet(client: BotClient) {
  const bots: Bot[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const result: { bots: Bot[]; next: number | null } = await client.call("fleet.summary", {
      offset,
    });
    if (!Array.isArray(result?.bots) || result.bots.length > 64)
      throw Error("Invalid fleet page");
    if (result.next !== null &&
        (!Number.isSafeInteger(result.next) || !result.bots.length || result.next !== offset + result.bots.length))
      throw Error("Invalid fleet cursor");
    // Reject incomplete pages before publishing them. The provider keeps its last good view.
    for (const bot of result.bots) {
      if (!bot?.botId || typeof bot.name !== "string" || !bot.identity?.avatar ||
          !Array.isArray(bot.identity.tags) || !Array.isArray(bot.active) ||
          bot.active.some(run => !run?.runId || !run.sessionId) ||
          !bot.capabilities || Object.values(bot.capabilities).some(c => !c))
        throw Error("Invalid bot summary");
      bots.push(bot);
    }
    offset = result.next;
  }
  return bots;
}
