export const PROVIDER_ROLES = ["chat", "vision", "embeddings", "media"] as const;
export type ProviderRole = (typeof PROVIDER_ROLES)[number];

export type Phase6Tone = "muted" | "verified" | "block" | "warn";

export interface ProviderListEntry {
  id: string;
  label: string;
  kind: string;
  baseUrl: string;
  model: string;
  roles: string[];
  declaredHosts: string[];
  secretRef: string;
  secretStatus: string;
}

export interface ProviderRoleInfo {
  chain: string[];
  providers: string[];
}

export interface ProviderCatalog {
  activeId: string;
  entries: ProviderListEntry[];
  fallbackChains?: Partial<Record<ProviderRole, string[]>>;
  roles?: Partial<Record<ProviderRole, ProviderRoleInfo>>;
}

export interface ProviderHealthShape {
  id: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface ArtifactListItem {
  artifactId: string;
  kind: string;
  mimeType: string;
  byteLength: number;
  artifactSha256: string;
  sidecarSha256: string;
  createdAt: string;
  providerId: string;
  model: string;
}

export interface ArtifactProvenance {
  artifactId: string;
  artifactSha256: string;
  sidecarSha256: string;
  mimeType: string;
  byteLength: number;
  kind: string;
  providerId: string;
  model: string;
  promptSha256: string;
  createdAt: string;
  auditEntryHash: string;
  auditSeq: number;
  sessionId?: string;
  runId?: string;
}

export interface ArtifactDetail {
  artifactId: string;
  kind: string;
  mimeType: string;
  byteLength: number;
  artifactSha256: string;
  sidecarSha256: string;
  provenance: ArtifactProvenance;
}

export interface ChannelView {
  id: string;
  adapter: string;
  enabled: boolean;
  origin: string;
  recipientAllowlist: string[];
  allowedCapabilities: string[];
  declaredHosts: string[];
  outboundHost: string;
  secretRef: string;
}

export interface ChannelReceiptView {
  id: string;
  channelId: string;
  adapter: string;
  recipient: string;
  messageSha256: string;
  outcome: string;
  code: string;
  createdAt: string;
  httpStatus?: number;
}

export type MissedRunPolicy = "skip" | "run_once" | "catch_up";

export interface SchedulerJobView {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  regulatoryMode: boolean;
  targetChannel: string;
  targetRecipient?: string;
  missedRunPolicy?: string;
  maxCatchUpRuns?: number;
  enabled: boolean;
  lastStatus?: string;
}

export interface SchedulerRunView {
  runId: string;
  jobId: string;
  scheduledFor: string;
  status: string;
  missedCount: number;
  regulatoryMode: boolean;
  citationCount: number;
  outputSha256?: string;
  channelId?: string;
  recipient?: string;
  deliveryReceiptId?: string;
  auditEntryHash?: string;
  error?: string;
}

export interface SchedulerReceiptView {
  receiptId: string;
  runId: string;
  jobId: string;
  channelId: string;
  recipient: string;
  host: string;
  outputSha256: string;
  deliveredAt: string;
  auditEntryHash?: string;
  httpStatus?: number;
}

export interface PendingApprovalView {
  id: string;
  toolName: string;
  summary: string;
  source?: string;
  status?: string;
  riskLevel?: string;
}

export type CitationVerificationStatus =
  | "verified"
  | "failed_closed"
  | "not_required"
  | "pending";

export function shortHash(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 16 ? `${value.slice(0, 12)}…` : value;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isProviderRole(value: string): value is ProviderRole {
  return (PROVIDER_ROLES as readonly string[]).includes(value);
}

export function roleChain(
  catalog: ProviderCatalog | null,
  role: ProviderRole
): string[] {
  const fromRoles = catalog?.roles?.[role]?.chain;
  if (fromRoles && fromRoles.length > 0) return fromRoles;
  return catalog?.fallbackChains?.[role] ?? [];
}

export function providersForRole(
  catalog: ProviderCatalog | null,
  role: ProviderRole
): string[] {
  const listed = catalog?.roles?.[role]?.providers;
  if (listed && listed.length > 0) return listed;
  return (catalog?.entries ?? [])
    .filter((entry) => entry.roles.includes(role))
    .map((entry) => entry.id);
}

export function healthById(
  results: readonly ProviderHealthShape[]
): Map<string, ProviderHealthShape> {
  return new Map(results.map((result) => [result.id, result]));
}

export function healthLabel(result: ProviderHealthShape | undefined): string {
  if (!result) return "unknown";
  return result.ok ? "available" : "unavailable";
}

export function healthTone(result: ProviderHealthShape | undefined): Phase6Tone {
  if (!result) return "muted";
  return result.ok ? "verified" : "block";
}

export function citationVerificationStatus(
  run: Pick<SchedulerRunView, "regulatoryMode" | "status" | "citationCount" | "error">
): CitationVerificationStatus {
  if (!run.regulatoryMode) return "not_required";
  if (run.status === "succeeded" && run.citationCount > 0) return "verified";
  if (
    run.status === "failed" ||
    run.error === "REGULATORY_CITATION_FAILED" ||
    run.citationCount === 0
  ) {
    return "failed_closed";
  }
  return "pending";
}

export function citationStatusLabel(status: CitationVerificationStatus): string {
  switch (status) {
    case "verified":
      return "citations verified";
    case "failed_closed":
      return "failed closed";
    case "not_required":
      return "not required";
    case "pending":
      return "pending";
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function missedPolicyLabel(policy: string | undefined): MissedRunPolicy | "unknown" {
  switch (policy) {
    case "skip":
    case "run_once":
    case "catch_up":
      return policy;
    default:
      return "unknown";
  }
}

export function pendingChannelApprovals<T extends PendingApprovalView>(
  approvals: readonly T[]
): T[] {
  return approvals.filter((approval) => {
    const pending = approval.status === undefined || approval.status === "pending";
    if (!pending) return false;
    return approval.toolName === "channels.send" || approval.source === "channels.send";
  });
}

export const CHANNEL_ISOLATION_NOTICE =
  "Inbound messages are stamped origin: channel:<id> and can never exceed the intersection of global policy and that channel's origin grants. A capability allowed for operator sessions stays denied when the channel was not granted it.";
