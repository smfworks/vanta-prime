import { BotError, type AgentProfileStore } from "@vanta-prime/agents";
import type { BotRuns } from "./botRuns.js";

const HISTORY = 128;

function bounds(offset: unknown = 0, limit: unknown = 32) {
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 64
  )
    throw new BotError("BOT_INVALID", "Invalid page.");
  return { offset, limit };
}
export function page<T>(items: T[], start?: unknown, size?: unknown) {
  const { offset, limit } = bounds(start, size);
  return {
    items: items.slice(offset, offset + limit),
    next: offset + limit < items.length ? offset + limit : null,
    total: items.length,
  };
}
export interface Activity {
  family?: string;
  sessionId: string;
  runId: string;
  status: string;
  timestamp: number;
  reason?: string;
}
type View = { sessionId?: string; timestamp: number };
function validRow(row: View) {
  return row && Number.isFinite(row.timestamp);
}
export function unread(activity: Activity[], views: View[]) {
  return activity.some(
    (a) =>
      !views.some(
        (v) => (!v.sessionId || v.sessionId === a.sessionId) && v.timestamp >= a.timestamp
      )
  );
}
export class BotSummary {
  constructor(
    private store: AgentProfileStore,
    private runs: BotRuns
  ) {}
  activity(id: string) {
    const rows = this.store.bindings.list<{ entries: Activity[] }>(id, "activity")[0]?.entries;
    return Array.isArray(rows) ? rows.slice(0, HISTORY).filter(validRow) : [];
  }
  record(id: string, event: Activity) {
    const entries = [event, ...this.activity(id)].slice(0, HISTORY);
    this.store.bindings.save(id, "activity", "recent", { entries });
  }
  read(id: string, sessionId?: string) {
    const timestamp = Date.now();
    const recent = this.activity(id);
    const views = this.views(id).filter(
      (v) =>
        v.sessionId !== sessionId &&
        (!v.sessionId || recent.some((a) => a.sessionId === v.sessionId))
    );
    views.push({ sessionId, timestamp });
    this.store.bindings.save(id, "view", "recent", { views: views.slice(-HISTORY - 1) });
    return { timestamp };
  }
  private views(id: string) {
    const rows = this.store.bindings.list<{ views: View[] }>(id, "view")[0]?.views;
    return Array.isArray(rows) ? rows.slice(-HISTORY - 1).filter(validRow) : [];
  }
  fleet(p: Record<string, unknown>) {
    const { offset, limit } = bounds(p.offset, p.limit);
    const { items, total } = this.store.bots.page(offset, limit);
    const pagination = { total, next: offset + limit < total ? offset + limit : null };
    const bindings = this.store.bindings;
    return {
      ...pagination,
      bots: items.map(({ metadata, agent }) => {
        const { botId, identity, status } = metadata;
        const active = this.runs.active(botId);
        const events = this.activity(botId);
        const views = this.views(botId);
        const latest = events[0];
        return {
          botId,
          identity,
          status,
          name: agent.name,
          createdAt: agent.createdAt,
          model: agent.model?.modelId,
          capabilities: agent.capabilities,
          skills: agent.skills.length,
          automations: bindings.list<{ enabled: boolean }>(botId, "job").filter((j) => j.enabled)
            .length,
          workflows: bindings.list<{ enabled: boolean }>(botId, "workflow").filter((j) => j.enabled)
            .length,
          active,
          latest,
          unread: unread(events, views),
          lastViewed: views.reduce((n, v) => Math.max(n, v.timestamp), 0),
        };
      }),
    };
  }
}
