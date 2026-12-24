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
    bots.push(...result.bots);
    if (result.next !== null && !(result.next > offset)) throw Error("Invalid fleet cursor");
    offset = result.next;
  }
  return bots;
}
