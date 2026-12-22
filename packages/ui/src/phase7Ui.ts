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
  endedAt: string;
  durationMs: number;
}

export interface UsageTotalsView {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  estimatedCostUsd: number;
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

export function formatUsd(value: number): string {
  return `$${value.toFixed(6)}`;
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
