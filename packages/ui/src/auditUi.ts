import type { Tone } from "./components/ui/Badge.js";
import { isRoutableSessionId } from "./router.js";
import type { AuditShape } from "./types.js";

export type AuditRange = "all" | "1h" | "24h" | "7d";

export interface AuditFilters {
  outcome: string;
  tool: string;
  session: string;
  range: AuditRange;
  search: string;
}

export interface AuditPage {
  events: AuditShape[];
  total: number;
  nextCursor: number | null;
  hasMore: boolean;
}

export interface AuditCheck {
  ok: boolean;
  count: number;
  brokenAt?: number;
}

export const NO_AUDIT_FILTERS: AuditFilters = {
  outcome: "",
  tool: "",
  session: "",
  range: "all",
  search: "",
};

export const OUTCOME_OPTIONS = [
  { value: "", label: "All" },
  { value: "allow", label: "Allow" },
  { value: "block", label: "Block" },
  { value: "require_approval", label: "Require approval" },
  { value: "modify", label: "Modify" },
] as const;

export const RANGE_OPTIONS = [
  { value: "all", label: "All time" },
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
] as const;

const HOUR = 3_600_000;
const RANGE_MS: Record<Exclude<AuditRange, "all">, number> = {
  "1h": HOUR,
  "24h": 24 * HOUR,
  "7d": 7 * 24 * HOUR,
};

export function hasAuditFilters(filters: AuditFilters): boolean {
  return (Object.keys(NO_AUDIT_FILTERS) as Array<keyof AuditFilters>).some(
    (key) => filters[key].trim() !== NO_AUDIT_FILTERS[key]
  );
}

/** Parameters for `audit.query`. The gateway does the filtering. */
export function auditQueryParams(
  filters: AuditFilters,
  now = Date.now()
): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.outcome) params.outcome = filters.outcome;
  if (filters.tool.trim()) params.toolName = filters.tool.trim();
  if (filters.session.trim()) params.sessionId = filters.session.trim();
  if (filters.search.trim()) params.search = filters.search.trim();
  if (filters.range !== "all") {
    params.since = new Date(now - RANGE_MS[filters.range]).toISOString();
  }
  return params;
}

/**
 * The gateway's filter rules, applied to one live event. The time range is not
 * checked, because a new event is inside every range.
 */
export function matchesAuditFilters(event: AuditShape, filters: AuditFilters): boolean {
  const has = (value: string | undefined, part: string) =>
    (value ?? "").toLowerCase().includes(part.trim().toLowerCase());
  return (
    (!filters.outcome || event.outcome === filters.outcome) &&
    has(event.toolName, filters.tool) &&
    (!filters.session.trim() || event.sessionId === filters.session.trim()) &&
    [event.toolName, event.reason, event.code, event.sessionId, event.agentId, event.hookId].some(
      (value) => has(value, filters.search)
    )
  );
}

export interface AuditFeed {
  /** Newest first. */
  events: AuditShape[];
  /** New events held back while the operator reads older ones. Newest first. */
  pending: AuditShape[];
  total: number;
  nextCursor: number | null;
}

/** Keeps a console that stays open for days from growing without limit. */
const MAX_FEED = 1_000;

function trimFeed(feed: AuditFeed): AuditFeed {
  if (feed.events.length <= MAX_FEED) return feed;
  const events = feed.events.slice(0, MAX_FEED);
  // The dropped events load again through "Load older events".
  return { ...feed, events, nextCursor: events[events.length - 1]!.id };
}

export function feedFromPage(page: AuditPage): AuditFeed {
  return { events: page.events, pending: [], total: page.total, nextCursor: page.nextCursor };
}

export function addOlder(feed: AuditFeed, page: AuditPage): AuditFeed {
  const oldest = feed.events.at(-1)?.id ?? Infinity;
  return {
    ...feed,
    events: [...feed.events, ...page.events.filter((event) => event.id < oldest)],
    nextCursor: page.nextCursor,
  };
}

/** Adds one matching live event. Anything already known, or older, is ignored. */
export function addLive(feed: AuditFeed, event: AuditShape, atTop: boolean): AuditFeed {
  const newest = feed.pending[0]?.id ?? feed.events[0]?.id ?? 0;
  if (event.id <= newest) return feed;
  const total = feed.total + 1;
  return atTop && feed.pending.length === 0
    ? trimFeed({ ...feed, total, events: [event, ...feed.events] })
    : { ...feed, total, pending: [event, ...feed.pending] };
}

export function showPending(feed: AuditFeed): AuditFeed {
  if (feed.pending.length === 0) return feed;
  return trimFeed({ ...feed, events: [...feed.pending, ...feed.events], pending: [] });
}

/**
 * Adds what was missed while disconnected, given a fresh first page. Returns a
 * new feed when too much was missed to join the two without a gap.
 */
export function catchUp(feed: AuditFeed, page: AuditPage, atTop: boolean): AuditFeed {
  const newest = feed.pending[0]?.id ?? feed.events[0]?.id ?? 0;
  const overlaps = !page.hasMore || page.events.some((event) => event.id <= newest);
  if (!overlaps) return feedFromPage(page);
  const joined = page.events.toReversed().reduce((next, event) => addLive(next, event, atTop), feed);
  return { ...joined, total: page.total };
}

export function outcomeTone(outcome: string): Tone {
  switch (outcome) {
    case "allow":
      return "success";
    case "block":
      return "danger";
    case "require_approval":
    case "modify":
      return "attention";
    default:
      return "neutral";
  }
}

export function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case "allow":
      return "Allowed";
    case "block":
      return "Blocked";
    case "require_approval":
      return "Needs approval";
    case "modify":
      return "Modified";
    default:
      return outcome || "Unknown";
  }
}

const CODE_SENTENCES: Record<string, (tool: string) => string> = {
  SETTINGS_CHANGED: () => "Security settings were changed.",
  SETTINGS_UPDATED: () => "Security settings were changed.",
  APPROVAL_GRANTED: (tool) => `A request to use ${tool} was approved.`,
  APPROVAL_DENIED: (tool) => `A request to use ${tool} was denied.`,
  APPROVAL_TIMEOUT: (tool) => `A request to use ${tool} expired without an answer.`,
  APPROVAL_EXPIRED: (tool) => `A request to use ${tool} expired when the gateway restarted.`,
  APPROVAL_CANCELLED: (tool) => `A request to use ${tool} was cancelled.`,
  ORIGIN_REJECTED: () => "A connection from a web origin that is not allowed was refused.",
  INTEGRITY_LOCKDOWN: () => "An integrity check failed and the gateway locked down.",
  SNAPSHOT_TAKEN: (tool) => `A snapshot was saved before ${tool} changed a file.`,
  ROLLBACK_APPLIED: () => "A file was restored from a snapshot.",
  ROLLBACK_REFUSED_INTEGRITY: () => "A snapshot restore was refused by an integrity check.",
  EVIDENCE_RECORDED: (tool) => `A failure in ${tool} was recorded as evidence.`,
  IMPROVE_CANDIDATE_PROPOSED: () => "An improvement was proposed.",
  IMPROVE_CANDIDATE_PROBED: () => "An improvement passed its probe.",
  IMPROVE_CANDIDATE_REJECTED: () => "An improvement was rejected.",
  IMPROVE_PROMOTED_SHADOW: () => "An improvement was approved and entered shadow.",
  IMPROVE_PROMOTION_FINALIZED: () => "An improvement became active.",
  IMPROVE_MANUAL_ROLLBACK: () => "An improvement was rolled back by an operator.",
  IMPROVE_AUTO_ROLLBACK: () => "An improvement was rolled back automatically.",
};

/** One plain sentence. The exact code and reason stay available beside it. */
export function describeAuditEvent(event: AuditShape): string {
  const known = CODE_SENTENCES[event.code ?? ""];
  if (known) return known(event.toolName);
  switch (event.outcome) {
    case "allow":
      return `${event.toolName} was allowed.`;
    case "block":
      return `${event.toolName} was blocked.`;
    case "require_approval":
      return `${event.toolName} needs an approval before it runs.`;
    case "modify":
      return `${event.toolName} was allowed after policy changed its input or output.`;
    default:
      return `${event.toolName}: ${event.outcome}`;
  }
}

export interface ParsedReason {
  text: string;
  fields: Array<{ name: string; value: string }>;
}

/** Some reasons are a sentence and some are a JSON object of facts. */
export function parseAuditReason(reason: string | undefined): ParsedReason {
  const text = reason?.trim() ?? "";
  if (!text.startsWith("{")) return { text, fields: [] };
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return {
      text: "",
      fields: Object.entries(parsed).map(([name, value]) => ({
        name,
        value: typeof value === "string" ? value : JSON.stringify(value),
      })),
    };
  } catch {
    return { text, fields: [] };
  }
}

export function approvalIdOf(event: AuditShape): string | null {
  return /\bapr_[0-9a-f]{16}\b/.exec(`${event.code ?? ""} ${event.reason ?? ""}`)?.[0] ?? null;
}

/** "gateway" is where the gateway files its own events; it is not a conversation. */
export function linkedSessionId(event: AuditShape): string | null {
  return event.sessionId && event.sessionId !== "gateway" && isRoutableSessionId(event.sessionId)
    ? event.sessionId
    : null;
}

const CSV_COLUMNS = [
  "id",
  "timestamp",
  "outcome",
  "toolName",
  "code",
  "reason",
  "sessionId",
  "agentId",
  "hookId",
  "evidenceSha256",
  "prevHash",
  "entryHash",
] as const satisfies ReadonlyArray<keyof AuditShape>;

function csvCell(value: string | number | undefined): string {
  const text = String(value ?? "");
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function auditCsv(events: readonly AuditShape[]): string {
  const rows = events.map((event) => CSV_COLUMNS.map((key) => csvCell(event[key])).join(","));
  return `${[CSV_COLUMNS.join(","), ...rows].join("\r\n")}\r\n`;
}
