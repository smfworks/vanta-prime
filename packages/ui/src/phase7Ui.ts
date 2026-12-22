export type Phase7Tone = "muted" | "verified" | "block" | "warn";

export interface AgentCapabilityGrantView {
  enabled: boolean;
  approval: string;
}

export interface AgentProfileView {
  id: string;
  name: string;
  description: string;
  skills: string[];
  capabilities: Record<string, AgentCapabilityGrantView>;
  workspaceRoot: string;
  enabled: boolean;
  systemPrompt?: string;
}

export interface RoutingRuleView {
  id: string;
  priority: number;
  match: Record<string, unknown>;
  targetAgentId: string;
  enabled: boolean;
}

export interface AgentMessageView {
  id: string;
  fromAgentId: string;
  toAgentId: string;
  origin: string;
  hopDepth: number;
  status: string;
  createdAt: string;
}

export interface TrustedIndexKeyView {
  keyId: string;
  publicKeyPem: string;
  addedAt: string;
  revoked: boolean;
  revokedAt?: string;
}

export interface IndexVerificationView {
  ok: boolean;
  code: string;
  keyId?: string;
  reason?: string;
  verifiedAt: string;
}

export interface ImportedSkillView {
  name: string;
  layer: string;
  dirPath: string;
  provenance: {
    importedAt: string;
    sourcePath: string;
    sha256: string;
    declaredCapabilities: string[];
    importerVersion: string;
  } | null;
}

export interface TimelineSpanView {
  spanId: string;
  runId: string;
  parentSpanId: string | null;
  agentId: string;
  component: string;
  operation: string;
  status: string;
  startedAt: string;
  /** Missing while the span is still running. */
  endedAt?: string | null;
  durationMs?: number | null;
  attributes?: Record<string, unknown>;
}

export interface UsageRecordView {
  recordId: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd?: number | null;
}

export interface RunTimelineView {
  runId: string;
  spans: TimelineSpanView[];
  usage: UsageRecordView[];
  totals: UsageTotalsView;
}

export interface UsageTotalsView {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd?: number | null;
  records: number;
}

export interface UsageGroupView extends UsageTotalsView {
  key: string;
}

export interface UsageSummaryView {
  totals: UsageTotalsView;
  byAgent: UsageGroupView[];
  byModel: UsageGroupView[];
  byProvider: UsageGroupView[];
}

export function enabledCapabilityGrants(
  capabilities: Record<string, AgentCapabilityGrantView> | undefined
): string[] {
  if (!capabilities) return [];
  return Object.entries(capabilities)
    .filter(([, grant]) => grant.enabled)
    .map(([key, grant]) => `${key}:${grant.approval}`);
}

export function agentStatusLabel(enabled: boolean): string {
  return enabled ? "enabled" : "disabled";
}

export function spanTone(status: string): Phase7Tone {
  if (status === "ok") return "verified";
  if (status === "denied") return "warn";
  if (status === "error") return "block";
  return "muted";
}

/** A cost that was never recorded is unknown, which is not the same as free. */
export function formatUsd(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(6)}` : "unknown";
}

/** The ledger totals 0 when it holds no records, so 0 only counts with a record behind it. */
export function costLabel(totals: UsageTotalsView | null | undefined): string {
  return totals && totals.records > 0 ? formatUsd(totals.estimatedCostUsd) : "unknown";
}

export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "unknown";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${Number((ms / 1000).toFixed(3))} s`;
}

export function isRunningSpan(span: TimelineSpanView): boolean {
  return span.status === "running" || !span.endedAt;
}

/** A message only when one was recorded. The gateway keeps raw text out of spans. */
export function spanError(span: TimelineSpanView): string | null {
  if (span.status !== "error" && span.status !== "denied") return null;
  for (const key of ["error", "errorMessage", "message", "reason", "code"]) {
    const value = span.attributes?.[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return span.status === "denied"
    ? "Refused by policy. This step has no recorded message."
    : "Failed. This step has no recorded message.";
}

/** Tool, model or provider, when the span names one. */
export function spanSubject(span: TimelineSpanView): string {
  return ["toolName", "tool", "model", "provider"]
    .map((key) => span.attributes?.[key])
    .filter((value): value is string => typeof value === "string" && value !== "")
    .join(" · ");
}

export interface WaterfallRow {
  span: TimelineSpanView;
  depth: number;
  /** Position and width of the timing bar, as percentages of the whole trace. */
  offsetPct: number;
  widthPct: number;
  durationMs: number | null;
}

export interface Waterfall {
  rows: WaterfallRow[];
  durationMs: number;
}

const spanStart = (span: TimelineSpanView): number => Date.parse(span.startedAt) || 0;
const spanDuration = (span: TimelineSpanView): number | null =>
  !isRunningSpan(span) && typeof span.durationMs === "number" ? span.durationMs : null;

/** Orders spans parent first. Spans with a missing or circular parent become roots. */
export function buildWaterfall(spans: readonly TimelineSpanView[]): Waterfall {
  if (spans.length === 0) return { rows: [], durationMs: 0 };
  const ordered = spans.toSorted((a, b) => spanStart(a) - spanStart(b));
  const start = spanStart(ordered[0]!);
  const end = Math.max(...ordered.map((span) => spanStart(span) + (spanDuration(span) ?? 0)));
  const total = end - start;
  const known = new Set(ordered.map((span) => span.spanId));
  const children = new Map<string | null, TimelineSpanView[]>();
  for (const span of ordered) {
    const parent = span.parentSpanId && known.has(span.parentSpanId) ? span.parentSpanId : null;
    children.set(parent, [...(children.get(parent) ?? []), span]);
  }
  const rows: WaterfallRow[] = [];
  const seen = new Set<string>();
  const visit = (span: TimelineSpanView, depth: number): void => {
    if (seen.has(span.spanId)) return;
    seen.add(span.spanId);
    const durationMs = spanDuration(span);
    const offsetPct = total > 0 ? ((spanStart(span) - start) / total) * 100 : 0;
    // A running span has no end yet, so its bar reaches the end of the trace.
    const widthPct =
      total > 0 && durationMs !== null ? (durationMs / total) * 100 : 100 - offsetPct;
    rows.push({ span, depth, offsetPct, widthPct, durationMs });
    for (const child of children.get(span.spanId) ?? []) visit(child, depth + 1);
  };
  for (const root of children.get(null) ?? []) visit(root, 0);
  for (const span of ordered) visit(span, 0);
  return { rows, durationMs: total };
}

export interface TraceSummary {
  runId: string;
  title: string;
  agentId: string;
  startedAt: string;
  durationMs: number;
  spanCount: number;
  status: "running" | "error" | "denied" | "ok";
}

/** One entry per run, most recently active first. */
export function summarizeTraces(spans: readonly TimelineSpanView[]): TraceSummary[] {
  const runs = new Map<string, TimelineSpanView[]>();
  for (const span of spans) runs.set(span.runId, [...(runs.get(span.runId) ?? []), span]);
  const lastActive = (runId: string) => Math.max(...runs.get(runId)!.map(spanStart));
  return [...runs]
    .map(([runId, group]): TraceSummary => {
      const { rows, durationMs } = buildWaterfall(group);
      const ordered = rows.map((row) => row.span);
      const first = ordered[0]!;
      const has = (status: string) => group.some((span) => span.status === status);
      return {
        runId,
        // The gateway's own root span is always called "run", which says nothing.
        title: ordered.find((span) => span.operation !== "run")?.operation ?? first.operation,
        agentId: first.agentId,
        startedAt: first.startedAt,
        durationMs,
        spanCount: group.length,
        status: group.some(isRunningSpan)
          ? "running"
          : has("error")
            ? "error"
            : has("denied")
              ? "denied"
              : "ok",
      };
    })
    .sort((a, b) => lastActive(b.runId) - lastActive(a.runId));
}

const TIMELINE_PAGE = 500;
const TIMELINE_MAX_PAGES = 20;

/**
 * Reads the timeline to its end. The gateway returns the oldest spans first,
 * so a single page would hide the newest runs on a busy gateway.
 */
export async function loadTimeline(
  list: (params: { limit: number; since?: string }) => Promise<TimelineSpanView[]>
): Promise<TimelineSpanView[]> {
  const spans = new Map<string, TimelineSpanView>();
  let since: string | undefined;
  for (let page = 0; page < TIMELINE_MAX_PAGES; page += 1) {
    const batch = await list({ limit: TIMELINE_PAGE, ...(since ? { since } : {}) });
    for (const span of batch) spans.set(span.spanId, span);
    const last = batch.at(-1)?.startedAt;
    if (batch.length < TIMELINE_PAGE || !last || last === since) break;
    since = last;
  }
  return [...spans.values()];
}

export function shortDigest(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 12)}…`;
}

export function keyStatusLabel(revoked: boolean): string {
  return revoked ? "revoked" : "active";
}

export function verificationLabel(status: IndexVerificationView | null): string {
  if (!status) return "not verified";
  return status.ok ? `verified (${status.code})` : `failed (${status.code})`;
}

export const ROUTE_CRITERIA = [
  { key: "channelId", label: "Channel ID", placeholder: "ops-hook" },
  { key: "topic", label: "Topic", placeholder: "releases" },
  { key: "intent", label: "Intent", placeholder: "summarize" },
  { key: "pattern", label: "Text pattern", placeholder: "deploy *" },
  { key: "origin", label: "Origin", placeholder: "channel:ops-hook" },
] as const;

/** "Any message", or every condition the rule checks. */
export function describeRouteMatch(match: Record<string, unknown>): string {
  if (match.default === true) return "Any message";
  const parts = ROUTE_CRITERIA.filter(({ key }) => typeof match[key] === "string").map(
    ({ key, label }) => `${label.toLowerCase()} is “${String(match[key])}”`
  );
  return parts.length > 0 ? `When ${parts.join(" and ")}` : "No conditions";
}

/** Suggests an id for a new agent or rule. The gateway accepts these characters only. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export interface VerifiedIndexView {
  ok: boolean;
  code: string;
  keyId?: string;
  reason?: string;
  payload?: {
    indexId: string;
    publishedAt: string;
    entries: Array<{
      id: string;
      kind: string;
      version: string;
      declaredCapabilities: string[];
    }>;
  };
}

export interface SkillImportReportView {
  ok: boolean;
  dryRun: boolean;
  imported: Array<{ name: string; declaredCapabilities: string[] }>;
  skipped: Array<{ name: string; reason: string }>;
  rejected: Array<{ name?: string; sourcePath: string; reason: string; code: string }>;
}

export interface ImportProblem {
  title: string;
  /** What the operator can do about it. */
  help: string;
  code: string;
}

const IMPORT_PROBLEMS: Record<string, { title: string; help: string }> = {
  INDEX_UNTRUSTED_KEY: {
    title: "This index is signed with a key you have not trusted",
    help: "If you know the publisher, add their public key under Trusted keys. Otherwise do not use it.",
  },
  INDEX_KEY_REVOKED: {
    title: "This index is signed with a key you revoked",
    help: "Ask the publisher for an index signed with a current key.",
  },
  INDEX_SIGNATURE_INVALID: {
    title: "The signature does not match",
    help: "The index was changed after it was signed, or it does not cover this skill. Download it again from the publisher.",
  },
  INDEX_DIGEST_MISMATCH: {
    title: "The skill files differ from the signed index",
    help: "The files changed after signing, or belong to another version. Download the library again.",
  },
  INDEX_PAYLOAD_INVALID: {
    title: "This is not a signed index",
    help: "Paste the whole index file. It needs a payload, a key ID and a signature.",
  },
  SKILL_IMPORT_COLLISION: {
    title: "A skill with this name is already installed",
    help: "Turn on “Replace existing skills” to overwrite it.",
  },
  SKILL_IMPORT_PATH_ESCAPE: {
    title: "The library points outside its own folder",
    help: "A link or path leads elsewhere on the machine. Do not import it until the publisher fixes this.",
  },
  SKILL_IMPORT_STRICT: {
    title: "The skill asks for more than it declares",
    help: "It mentions tools or access that its header does not list. Ask the publisher to declare them.",
  },
  SKILL_IMPORT_REJECTED: {
    title: "The library could not be read",
    help: "Check that the folder exists on the gateway machine and contains SKILL.md files.",
  },
};

/** Explains a refusal. The gateway puts a code first, as in "CODE: detail". */
export function explainImportProblem(message: string, code?: string): ImportProblem {
  const found = code ?? /^([A-Z][A-Z_]+):/.exec(message)?.[1] ?? "";
  const known = IMPORT_PROBLEMS[found];
  return known
    ? { ...known, code: found }
    : { title: "The gateway refused this", help: message, code: found };
}
