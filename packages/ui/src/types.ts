import type { StoredProviders } from "./wizardProviders.js";

export interface CapMeta {
  key: string;
  label: string;
  description: string;
  risk: "low" | "medium" | "high";
  defaultApproval: "ask" | "allow";
}

export interface CapState {
  enabled: boolean;
  approval: "ask" | "allow";
}

export interface SettingsShape {
  capabilities: Record<string, CapState>;
  regulatory: { enabled: boolean; validatedSources: unknown[] };
  providers?: StoredProviders;
}

export interface SourceShape {
  id: string;
  title: string;
  uri: string;
  version: string;
  sha256: string;
  approvedBy: string;
  approvedAt: string;
}

export interface AuditShape {
  id: number;
  timestamp: string;
  toolName: string;
  hookId: string;
  outcome: string;
  sessionId: string;
  agentId: string;
  code?: string;
  reason?: string;
  evidenceSha256?: string;
  prevHash: string;
  entryHash: string;
}

export interface CronShape {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  prompt: string;
  regulatoryMode: boolean;
  targetChannel: string;
  targetRecipient?: string;
  missedRunPolicy?: "skip" | "run_once" | "catch_up";
  maxCatchUpRuns?: number;
  enabled: boolean;
  lastRunAt?: string;
  lastStatus?: string;
  /** Absent when the schedule is paused, or the gateway does not report it. */
  nextRunAt?: string;
}

export type VerdictChip = "PASS" | "REPAIRED" | "FAIL" | "POST-CHECK FAIL";

export interface BlockedToolShape {
  toolName: string;
  code: string;
  reason: string;
}

export interface ToolErrorShape {
  toolName: string;
  message: string;
}

export interface VerificationShape {
  proposalId?: string;
  parentProposalId?: string;
  toolName: string;
  /** pass, repaired, fail, exhausted or post_check_fail. */
  status: string;
  reasons: string[];
}

export interface TurnUsageShape {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  estimated?: boolean;
}

export interface CitationShape {
  handle: string;
  sourceId: string;
  title: string;
  uri: string;
  version: string;
  location: string;
}

export interface PromptResult {
  output: string;
  regulatoryPassed?: boolean;
  blockedTools?: BlockedToolShape[];
  toolErrors?: ToolErrorShape[];
  cancelled?: boolean;
  stopReason?: string;
  durationMs?: number;
  usage?: TurnUsageShape;
  verifications?: VerificationShape[];
  manifest?: { citations?: CitationShape[] };
}

export interface TranscriptEntry {
  sessionId: string;
  role: "user" | "assistant" | "tool";
  content: string;
  timestamp: string;
  toolName?: string;
  verdict?: string;
}

export interface CapResult {
  settings?: SettingsShape;
  effectiveMode?: string;
}

export interface IngestResult {
  source: SourceShape;
  chunkCount: number;
  sources: SourceShape[];
}

export interface CronCreateResult {
  created: boolean;
  blockedReason?: string;
  job?: CronShape;
}

export interface TriggerResult {
  executed: boolean;
  delivered: boolean;
  output?: string;
  blockedReason?: string;
}

export interface SnapshotShape {
  id: string;
  path: string;
  beforeSha256: string | null;
  afterSha256: string | null;
  proposalId?: string;
  sessionId: string;
  toolName: string;
  createdAt: string;
  evidenceSha256: string;
}

export interface RestoreResult {
  restored: boolean;
  snapshotId?: string;
  path?: string;
  code?: string;
  reason?: string;
}

export interface SubagentShape {
  id: string;
  role: string;
  status: string;
  backend: "local" | "docker" | "ssh";
  capabilities: string[];
  createdAt: string;
  killedAt?: string;
  terminationVerified?: boolean;
  task: string;
  name?: string;
  isolation?: string;
  allowedTools?: string[];
  usage?: {
    rounds: number;
    activeMs: number;
    tokens: number;
    toolCalls: number;
  };
  budget?: {
    maxRounds: number;
    maxWallClockMs: number;
    maxTotalTokens: number;
    maxToolCalls: number;
  };
}

export interface ApprovalRecord {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
  capability?: string;
  agentId?: string;
  sessionId?: string;
  backend?: string;
  source?: string;
  status?: string;
  createdAt?: string;
  expiresAt?: string;
  diffPreview?: string;
}

export interface IntegrityLockdownShape {
  active: boolean;
  reason: string;
  detectedAt: string;
  auditBrokenAtId?: number;
  badSourceIds?: string[];
}

export interface IntegrityStatusShape {
  ok: boolean;
  lockdown: IntegrityLockdownShape;
  /** While locked down, these still report the most recent check. */
  auditChainValid: boolean;
  sourcesValid: boolean;
  brokenAtId: number | null;
  badSourceIds: string[];
}

export type { ConnectionPhase as ConsoleStatus } from "./connectionState.js";

export interface BotCapabilities {
  apiVersion: "vanta.bots/v1";
  features: Record<string, boolean>;
  methods?: string[];
}
export type BotDiscovery =
  | { state: "legacy" | "denied" }
  | { state: "unavailable"; previous?: BotCapabilities }
  | { state: "available"; capabilities: BotCapabilities };
export type BotMethod =
  | "studio.preview"
  | "studio.provision"
  | "studio.apply"
  | "studio.export"
  | "studio.clone"
  | "studio.impact"
  | "studio.delete"
  | "studio.policy"
  | "studio.avatar"
  | "studio.image"
  | "studio.note"
  | "fleet.summary"
  | "botActivity.list"
  | "botActivity.read"
  | "bots.list"
  | "bots.get"
  | "bots.create"
  | "bots.update"
  | "bots.pause"
  | "bots.resume"
  | "bots.archive"
  | "bots.restore"
  | "botSkills.list"
  | "botSkills.attach"
  | "botSkills.update"
  | "botSkills.detach"
  | "botWorkflows.list"
  | "botWorkflows.bind"
  | "botWorkflows.update"
  | "botWorkflows.unbind"
  | "botWorkflows.run"
  | "botWorkflows.runs"
  | "botWorkflows.status"
  | "botWorkflows.cancel"
  | "automations.list"
  | "automations.create"
  | "automations.update"
  | "automations.delete"
  | "automations.trigger"
  | "automations.preview"
  | "automations.history"
  | "botSessions.branch"
  | "botSessions.create"
  | "botSessions.list"
  | "botSessions.get"
  | "botSessions.search"
  | "botSessions.export"
  | "botSessions.update"
  | "botContext.search"
  | "botContext.summary"
  | "botContext.attach"
  | "botAssets.get"
  | "botAssets.remove"
  | "botChat.send"
  | "botChat.status"
  | "botChat.reconcile"
  | "botChat.cancel";
