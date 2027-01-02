import metadata from "../package.json" with { type: "json" };
import { BotResources } from "./botResources.js";
import { botHandlers } from "./botHandlers.js";
import { handleBotHttp } from "./botHttp.js";
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import {
  AuditLog,
  AuditQueryError,
  CAPABILITY_KEYS,
  CAPABILITY_META,
  PolicyEngine,
  SettingsStore,
  ACP_CALLER_HEADER,
  ACP_WS_PROTOCOL,
  applySettingsPatch,
  commitAuditedSettingsChange,
  effectiveMode,
  enabledCapabilityCount,
  listProviders,
  listProviderRoles,
  listPosturePresets,
  stampConnectionOrigin,
  redactSettingsValue,
  scrubSecrets,
  verifyRegulatoryOutput,
  SETTINGS_UPDATED_CODE,
  SettingsValidationError,
  createSelfModifyTicket,
  effectiveRegulatory,
  hashSelfModifyArgs,
  type ApprovalMode,
  type AuditEventRow,
  type AuditOutcome,
  type AuditQueryOptions,
  loopbackBindHost,
  type CallerOrigin,
  type CapabilityKey,
  type ProviderKind,
  type ValidatedSource,
  type VantaSecuritySettings,
  type FetchLike,
} from "@vanta-prime/policy";
import {
  AgentMessageBus,
  AgentMessageStore,
  AgentProfileStore,
  AgentRouter,
  AGENT_ID_REGEX,
  assertAgentSkill,
  assertAgentWorkspacePath,
  evaluateAgentCapability,
  evaluateAgentRelayedCapability,
  isAgentError,
  type AgentMessageStatus,
} from "@vanta-prime/agents";
import {
  ObservabilityStore,
  agentIdFromRpcParams,
  allowlistRpcAttributes,
  componentForRpc,
  isObservabilityError,
  runIdFromRpcParams,
  shouldInstrumentRpc,
  statusForRpcError,
  type SpanStatus,
} from "@vanta-prime/observability";
import { ValidatedSourceRegistry } from "@vanta-prime/sources";
import {
  IndexTrustStore,
  SKILL_NAME_REGEX,
  SkillRegistry,
  defaultIndexTrustStorePath,
  digestSkillDirectory,
  importSkillLibrary,
  isSkillLayer,
  parseSkillMarkdown,
  resolveLayeredSkillRoots,
  validateSkillMarkdown,
  verifySignedIndex,
  type IndexArtifactInput,
  type SkillSummary,
} from "@vanta-prime/skills";
import {
  contextForProfile,
  peerWorkspaceRoots,
  ensureSystemAgentProfiles,
  relayPromptFor,
  resolvePromptAgent,
} from "./agentTurn.js";
import { listImportedSkills } from "./importedSkills.js";
import {
  gatewayApiVersionInfo,
  lookupRpcHandler,
  rpcAccessError,
  sanitizeRpcParams,
} from "./api.js";
import {
  PluginManager,
  handleUiBridgeMessage,
  isPluginError,
  type PluginPermissions,
} from "@vanta-prime/plugins";
import {
  createPluginBindingState,
  syncPluginRuntimeBindings,
} from "./pluginBindings.js";
import { MemoryStore, isValidSessionId } from "@vanta-prime/memory";
import {
  ArtifactStore,
  MediaGenerateError,
  MediaGenerateService,
  bindMediaGenerateHost,
  type ArtifactKind,
} from "@vanta-prime/media";
import {
  ChannelError,
  ChannelManager,
  type ChannelFetch,
} from "@vanta-prime/channels";
import {
  AgentRuntime,
  CANCELLED_TURN_OUTPUT,
  registerSkillTools,
  systemAgentContext,
  type LlmProvider,
  type ChatContentPart,
  type RunTurnResult,
  type VerificationEvent,
} from "@vanta-prime/runtime";
import {
  RoleRoutingProvider,
  createRegistryFromSettings,
  embedTextWithRegistry,
  resolveGatewayProvider,
  runProviderTest,
} from "./providers.js";
import {
  BrowserAutomation,
  LocalBackend,
  ProviderRegistry,
  SubagentManager,
  imageToDataUri,
  toImageAuditRecord,
  validateImageDataUri,
  validateImageFile,
  type SubagentManagerOptions,
  type SubagentRole,
} from "@vanta-prime/backends";
import { CronScheduler, type SchedulerRunStatus } from "@vanta-prime/scheduler";
import {
  EvidenceStore,
  SnapshotStore,
  Verifier,
  classifyFailure,
  createProposal,
  fallbackDirective,
  restoreSnapshot,
  type FailureClass,
  type SnapshotRecord,
} from "@vanta-prime/verify";
import {
  CandidateError,
  CandidateManager,
  LessonsStore,
  LessonStoreError,
  ProbeRunner,
  ProbeRunnerError,
  PromotionError,
  PromotionManager,
  validateCandidatePatches,
  type CandidateChange,
  type CandidateEvidenceRef,
  type CandidateProposeInput,
  type CandidateTargetKind,
  type JudgeVerdict,
  type LessonEvidenceRef,
  type LessonListFilter,
  type LessonScope,
  type LessonStatus,
  type ProbeBudget,
  type ProbeCandidatePatch,
  type ProbeFixture,
  type ProbeIsolationMode,
  type ProbeRun,
  type TightenVerifyCheckProposal,
} from "@vanta-prime/improve";
import { WorkflowError, WorkflowRunner } from "@vanta-prime/workflows";
import { VcsError, VcsService } from "@vanta-prime/vcs";
import { buildCandidateView, buildPromotionView } from "./improveViews.js";
import {
  ApprovalBroker,
  approvalBackendForRequest,
} from "./approvals.js";
import { registerCoreTools } from "./tools.js";
import {
  DeskClient,
  parseDeskConfig,
  type DeskConfig,
  type DeskFetchLike,
} from "./deskClient.js";
import {
  GuardClient,
  type GuardConfig,
  type GuardFetchLike,
  handleGuardHttp,
  parseGuardConfig,
  probeGuardStatus,
  publicGuardSummary,
} from "./guardClient.js";
import { handleDeskHttp } from "./deskHttp.js";
import { registerDeskTools } from "./deskTools.js";
import { captureFailureEvidence, createPolicyScrubber } from "./evidenceCapture.js";
import { createDefenderRunner, ingestDefenderFindings } from "./defender.js";
import type { WebFetchSeams } from "./webFetch.js";
import { ApprovalStore } from "./approvalStore.js";
import { PersistentDriver } from "./persistent/driver.js";
import {
  GeneralSubagentManager,
  isGeneralizedSpawnParams,
} from "./subagents/manager.js";
import {
  corsHeadersForOrigin,
  evaluateOrigin,
  isWildcardHost,
  normalizeOrigin,
  parseAllowedOrigins,
  readOriginHeader,
} from "./originAllowlist.js";
import { resolveUiDistDir, serveStaticUi } from "./staticUi.js";
import {
  DEFAULT_TICKET_TTL_MS,
  SessionTicketStore,
  extractTicket,
} from "./sessionTickets.js";
import {
  DEFAULT_INTEGRITY_CHECK_INTERVAL_MS,
  inactiveLockdown,
  integrityLockdownMessage,
  isForensicOrRecoveryRpc,
  runIntegrityChecks,
  type IntegrityCheckResult,
  type IntegrityLockdownState,
} from "./integrity.js";

export const GATEWAY_VERSION = metadata.version;
export const DEFAULT_WS_MAX_PAYLOAD = 2 * 1024 * 1024;
export {
  FROZEN_RPC_METHODS_V1,
  PLUGIN_SDK_API_VERSION,
  RPC_API_VERSION,
  gatewayApiVersionInfo,
  type FrozenRpcMethodV1,
  type GatewayApiVersionInfo,
} from "./api.js";
export { SKILL_SCHEMA_VERSION } from "@vanta-prime/skills";

export interface GatewayOptions {
  workspaceRoot: string;
  token: string;
  host?: string;
  port?: number;
  /** Injectable model provider (tests); defaults to an OpenAI-compatible endpoint. */
  provider?: LlmProvider;
  model?: string;
  llmBaseUrl?: string;
  llmApiKey?: string;
  /** Home directory used to resolve file: secret references. */
  homeDir?: string;
  /** Injectable fetch used by providers.test. */
  llmFetch?: FetchLike;
  /** How long an unanswered approval request waits before failing closed. */
  approvalTimeoutMs?: number;
  /** Injectable browser automation (tests); defaults to an isolated Chromium instance. */
  browserAutomation?: BrowserAutomation;
  /** Subagent backend options; SSH defaults can also come from VANTA_SSH_* env. */
  subagentOptions?: SubagentManagerOptions;
  /** Maximum WebSocket message size in bytes. Defaults to 2 MiB. */
  maxPayload?: number;
  /** Injectable web_fetch seams for tests; production uses global fetch and DNS. */
  webFetch?: WebFetchSeams;
  /** Independent verifier. Defaults to enabled with `<workspace>/evidence/`. Pass `false` to disable. */
  verifier?: Verifier | false;
  /**
   * Periodic integrity scan interval. Unref'd so tests and CLI processes can
   * exit. Pass `0` to disable the timer. Defaults to 30 seconds.
   */
  integrityCheckIntervalMs?: number;
  /** Override for the hash-chained audit database. Defaults to `<workspace>/vanta.db`. */
  auditDbPath?: string;
  /** Override for the validated source registry. Defaults to `<workspace>/sources.db`. */
  sourcesDbPath?: string;
  /** Override for persisted settings. Defaults to `<workspace>/settings.json`. */
  settingsPath?: string;
  /** Override for the memory/session database. Defaults to `<workspace>/vanta.db`. */
  memoryDbPath?: string;
  /**
   * Extra browser Origins allowed to open the Operator Console against this
   * gateway. Loopback Origins are always allowed. Combined with
   * `VANTA_ALLOWED_ORIGINS` (comma-separated).
   */
  allowedOrigins?: string[];
  /** Lifetime of a single-use WebSocket session ticket. Defaults to 45 seconds. */
  ticketTtlMs?: number;
  /** Optional shipped skills directory (lowest precedence). */
  bundledSkillsDir?: string;
  /** Optional user skills directory. Defaults to `<homeDir>/skills` when homeDir is set. */
  userSkillsDir?: string;
  /** Optional agent-scoped skills directory (highest precedence). */
  agentSkillsDir?: string;
  /**
   * Watch skill roots for changes. Defaults to true. Watchers are unref'd and
   * closed during gateway shutdown.
   */
  skillWatch?: boolean;
  /** Debounce window for skill filesystem events. Defaults to 125ms. */
  skillWatchDebounceMs?: number;
  /** Managed plugin store. Defaults to `<homeDir>/plugins` or `<workspace>/plugins`. */
  pluginsDir?: string;
  /** Override for channel adapter config. Defaults to `<workspace>/channels.json`. */
  channelsPath?: string;
  /** Injectable fetch used by channel adapters (tests). */
  channelFetch?: ChannelFetch;
  /**
   * Built Operator Console to serve on the gateway origin. Defaults to
   * `VANTA_UI_DIST_DIR`, then the workspace's `packages/ui/dist`.
   */
  uiDistDir?: string;
  /** Optional Vanta Desk loopback gateway config; defaults to VANTA_DESK_URL / VANTA_DESK_GATEWAY_TOKEN env. Pass null to disable. */
  desk?: DeskConfig | null;
  /** Injectable fetch for Vanta Desk requests (tests). */
  deskFetch?: DeskFetchLike;
  /** Optional Vanta Guard loopback approval config; defaults to VANTA_GUARD_URL / VANTA_GUARD_TOKEN / VANTA_GUARD_SOCKET env. Pass null to disable. */
  guard?: GuardConfig | null;
  /** Injectable fetch for Vanta Guard HTTP requests (tests). */
  guardFetch?: GuardFetchLike;
}

export interface GatewayHandle {
  wss: WebSocketServer;
  host: string;
  port: number;
  policy: PolicyEngine;
  getSettings(): VantaSecuritySettings;
  getIntegrityStatus(): IntegrityCheckResult;
  rpcMethods: string[];
  close(): Promise<void>;
}

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

interface RpcError {
  code: number;
  message: string;
}

const VALID_BACKENDS = new Set(["local", "docker", "ssh"]);

function tokenMatches(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractBearerToken(req: {
  headers?: Record<string, unknown>;
}): string | undefined {
  const header = req.headers?.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    return token.length > 0 ? token : undefined;
  }
  return undefined;
}

function extractQueryToken(req: { url?: string }): string | undefined {
  if (typeof req.url !== "string") return undefined;
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    const queryToken = url.searchParams.get("token");
    if (queryToken) return queryToken;
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function extractToken(req: { headers?: Record<string, unknown>; url?: string }): string | undefined {
  return extractBearerToken(req) ?? extractQueryToken(req);
}

let warnedLegacyQueryToken = false;

function warnLegacyQueryToken(): void {
  if (warnedLegacyQueryToken) return;
  warnedLegacyQueryToken = true;
  console.warn(
    "[Vanta Prime] WebSocket query-token authentication is deprecated; prefer Authorization Bearer or a single-use session ticket."
  );
}

function isCapabilityKey(value: unknown): value is CapabilityKey {
  return (
    typeof value === "string" &&
    (CAPABILITY_KEYS as readonly string[]).includes(value)
  );
}

function isApprovalMode(value: unknown): value is ApprovalMode {
  return value === "ask" || value === "allow";
}

function parseSessionId(
  value: unknown,
  fallback?: string
): { ok: true; sessionId: string } | { ok: false; message: string } {
  if (typeof value === "string" && value.length > 0) {
    if (!isValidSessionId(value)) {
      return { ok: false, message: "Invalid sessionId." };
    }
    return { ok: true, sessionId: value };
  }
  if (fallback && isValidSessionId(fallback)) {
    return { ok: true, sessionId: fallback };
  }
  return { ok: false, message: "sessionId is required." };
}

function subagentOptionsFromEnv(): SubagentManagerOptions | undefined {
  const host = process.env.VANTA_SSH_HOST?.trim();
  const username = process.env.VANTA_SSH_USER?.trim();
  if (!host || !username) return undefined;

  const sshConfig: NonNullable<SubagentManagerOptions["sshConfigs"]>[string] = {
    host,
    username,
  };
  const rawPort = process.env.VANTA_SSH_PORT?.trim();
  if (rawPort) {
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("VANTA_SSH_PORT must be an integer between 1 and 65535.");
    }
    sshConfig.port = port;
  }
  const privateKeyPath = process.env.VANTA_SSH_PRIVATE_KEY_PATH?.trim();
  if (privateKeyPath) {
    sshConfig.privateKey = fs.readFileSync(path.resolve(privateKeyPath), "utf8");
  }
  const password = process.env.VANTA_SSH_PASSWORD;
  if (password) sshConfig.password = password;

  return { sshConfigs: { default: sshConfig } };
}

/**
 * Reads the optional `audit.query` filters. Missing, null and empty values mean
 * "no filter". A value of the wrong type is an error, because ignoring it would
 * return more events than the caller asked for.
 */
function parseAuditQuery(params: Record<string, unknown>): AuditQueryOptions {
  const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== "";
  const query: AuditQueryOptions = {};
  for (const key of ["toolName", "sessionId", "agentId", "search", "since", "until"] as const) {
    const value = params[key];
    if (!isSet(value)) continue;
    if (typeof value !== "string") throw new AuditQueryError(`${key} must be a string.`);
    query[key] = value;
  }
  if (isSet(params.outcome)) {
    // AuditLog.query rejects names that are not outcomes.
    query.outcome = params.outcome as AuditOutcome | AuditOutcome[];
  }
  if (isSet(params.cursor)) query.cursor = params.cursor as number;
  // 1.0 callers already rely on any other limit falling back to the default.
  if (typeof params.limit === "number" && Number.isFinite(params.limit)) {
    query.limit = params.limit;
  }
  return query;
}

function parseRunStatus(value: unknown): SchedulerRunStatus | undefined {
  switch (value) {
    case "succeeded":
    case "failed":
    case "skipped_missed":
    case "blocked_lockdown":
    case "blocked_policy":
      return value;
    default:
      return undefined;
  }
}

export async function createGateway(
  options: GatewayOptions
): Promise<GatewayHandle> {
  const host = loopbackBindHost(options.host ?? "127.0.0.1");
  const port = options.port ?? 18789;
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const token = options.token;

  if (!token || token.length < 16) {
    throw new Error("Gateway token must be at least 16 characters.");
  }

  fs.mkdirSync(workspaceRoot, { recursive: true });

  const store = new SettingsStore(workspaceRoot, options.settingsPath);
  let settings = store.loadSync();
  const auditDbPath = options.auditDbPath
    ? path.resolve(options.auditDbPath)
    : path.join(workspaceRoot, "vanta.db");
  fs.mkdirSync(path.dirname(auditDbPath), { recursive: true });
  const audit = new AuditLog(auditDbPath);
  const approvalStore = new ApprovalStore(auditDbPath);
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins);
  const uiDistDir = resolveUiDistDir(options.uiDistDir);
  const tickets = new SessionTicketStore(options.ticketTtlMs ?? DEFAULT_TICKET_TTL_MS);
  const homeDir =
    options.homeDir ??
    (options.settingsPath ? path.dirname(path.resolve(options.settingsPath)) : workspaceRoot);
  const guardConfigState = parseGuardConfig(options.guard);
  const guardClient =
    guardConfigState.configured && guardConfigState.config
      ? new GuardClient(guardConfigState.config, options.guardFetch)
      : null;
  const guardService = { state: guardConfigState, client: guardClient };
  const redactionSecrets = [
    token,
    ...(options.llmApiKey ? [options.llmApiKey] : []),
    ...(process.env.VANTA_LLM_API_KEY ? [process.env.VANTA_LLM_API_KEY] : []),
    ...(process.env.VANTA_SSH_PASSWORD ? [process.env.VANTA_SSH_PASSWORD] : []),
    ...(guardConfigState.config?.token ? [guardConfigState.config.token] : []),
    ...(process.env.VANTA_GUARD_TOKEN ? [process.env.VANTA_GUARD_TOKEN] : []),
  ];
  const resolvedProvider = resolveGatewayProvider(settings, {
    llmBaseUrl: options.llmBaseUrl,
    llmApiKey: options.llmApiKey,
    model: options.model,
    homeDir,
  });
  if (resolvedProvider.apiKey && resolvedProvider.apiKey.length >= 8) {
    redactionSecrets.push(resolvedProvider.apiKey);
  }
  const policy = new PolicyEngine(settings, {
    audit,
    redactionSecrets,
    hookTimeoutMs: 8_000,
  });
  const clients = new Set<WebSocket>();
  audit.onAppend((row) => broadcastAuditRow(row));

  const sourcesDbPath = options.sourcesDbPath
    ? path.resolve(options.sourcesDbPath)
    : path.join(workspaceRoot, "sources.db");
  fs.mkdirSync(path.dirname(sourcesDbPath), { recursive: true });
  const registry = new ValidatedSourceRegistry(sourcesDbPath);
  let lockdown: IntegrityLockdownState = inactiveLockdown();
  let lastIntegrity: IntegrityCheckResult = {
    ok: true,
    lockdown,
    auditChainValid: true,
    sourcesValid: true,
    brokenAtId: null,
    badSourceIds: [],
  };
  let snapshotTakenHook: ((snapshot: SnapshotRecord) => void) | undefined;
  let persistentDriver: PersistentDriver | undefined;
  let workflowRunner: WorkflowRunner | undefined;
  let vcsService: VcsService | undefined;
  let generalSubagents: GeneralSubagentManager | undefined;
  let probeRunner: ProbeRunner | undefined;
  let promotionManager: PromotionManager | undefined;
  const snapshots = new SnapshotStore({
    workspaceRoot,
    auditLog: audit,
    onTaken: (snapshot) => snapshotTakenHook?.(snapshot),
  });
  const evidenceStore = new EvidenceStore({ workspaceRoot });
  const evidenceServices = { store: evidenceStore, policy, audit };
  const verifyStoredEvidence = (ref: { evidenceId: string; evidenceSha256: string; auditHash?: string }): boolean => {
    const row = evidenceStore.get(ref.evidenceId);
    if (!row || !row.integrity.ok) return false;
    if (row.record.evidenceSha256 !== ref.evidenceSha256) return false;
    if (!evidenceStore.verifyIntegrity(row.record).ok) return false;
    if (ref.auditHash) {
      const inEvidence = row.record.auditRefs.some((auditRef) => auditRef.hash === ref.auditHash);
      const inAudit = audit.tail(200).some((event) => event.entryHash === ref.auditHash);
      if (!inEvidence && !inAudit) return false;
    }
    return true;
  };
  const lessonsStore = new LessonsStore({
    workspaceRoot,
    snapshots,
    audit,
    isLockdownActive: () => lockdown.active,
    scrubFn: createPolicyScrubber(policy, {
      sessionId: "gateway",
      agentId: "operator",
      toolName: "improve.lessons",
    }),
    verifyEvidence: verifyStoredEvidence,
  });
  const candidateManager = new CandidateManager({
    workspaceRoot,
    snapshots,
    audit,
    isLockdownActive: () => lockdown.active,
    scrubFn: createPolicyScrubber(policy, {
      sessionId: "gateway",
      agentId: "operator",
      toolName: "improve.candidates",
    }),
    verifyEvidence: verifyStoredEvidence,
  });
  const evidenceJobs: Array<Promise<unknown>> = [];
  const enqueueEvidence = (
    input: Parameters<typeof captureFailureEvidence>[1]
  ): void => {
    evidenceJobs.push(captureFailureEvidence(evidenceServices, input));
  };
  const flushEvidence = async (): Promise<void> => {
    const jobs = evidenceJobs.splice(0, evidenceJobs.length);
    await Promise.all(jobs);
  };
  const skills = new SkillRegistry(
    {
      workspaceRoot,
      roots: resolveLayeredSkillRoots({
        workspaceRoot,
        homeDir,
        bundledSkillsDir:
          options.bundledSkillsDir ?? process.env.VANTA_BUNDLED_SKILLS,
        userSkillsDir: options.userSkillsDir ?? process.env.VANTA_USER_SKILLS,
        agentSkillsDir:
          options.agentSkillsDir ?? process.env.VANTA_AGENT_SKILLS_DIR,
      }),
      watchDebounceMs: options.skillWatchDebounceMs,
    },
    policy,
    snapshots
  );
  await skills.reloadIndex();
  if (options.skillWatch !== false) {
    skills.startWatching((snapshot) => {
      broadcast("skillsChanged", { ...snapshot });
    });
  }
  const pluginsDir = options.pluginsDir
    ? path.resolve(options.pluginsDir)
    : path.join(homeDir, "plugins");
  const plugins = new PluginManager({
    stateDir: pluginsDir,
    audit,
    getSettings: () => settings,
    sessionId: "gateway",
    host: {
      extraRedactionSecrets: redactionSecrets,
    },
  });
  await plugins.startActiveHosts();
  const memoryDbPath = options.memoryDbPath
    ? path.resolve(options.memoryDbPath)
    : path.join(workspaceRoot, "vanta.db");
  fs.mkdirSync(path.dirname(memoryDbPath), { recursive: true });
  const memory = new MemoryStore(workspaceRoot, policy, {
    dbPath: memoryDbPath,
    snapshots,
  });
  const artifactStore = new ArtifactStore({ workspaceRoot, audit });
  const channelRuntime: { manager?: ChannelManager } = {};
  const agentStore = new AgentProfileStore({ workspaceRoot, audit });
  ensureSystemAgentProfiles(agentStore, workspaceRoot);
  const agentRouter = new AgentRouter({ store: agentStore, audit });
  const indexTrust = new IndexTrustStore({
    storePath: defaultIndexTrustStorePath(workspaceRoot),
    audit,
    sessionId: "gateway",
    agentId: "operator",
  });
  const agentMessages = new AgentMessageStore({ workspaceRoot, audit });
  const agentBus = new AgentMessageBus({
    profiles: agentStore,
    messages: agentMessages,
    audit,
  });
  const observability = new ObservabilityStore({ workspaceRoot });
  const runParentSpans = new Map<string, string>();
  const rpcTrace = new AsyncLocalStorage<{
    spanId: string;
    status: SpanStatus;
  }>();
  let lastIndexVerification: {
    ok: boolean;
    code: string;
    keyId?: string;
    reason?: string;
    verifiedAt: string;
  } | null = null;

  function sendAgentError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown,
    fallback: string
  ): void {
    if (isAgentError(err)) {
      sendError(ws, id, -32000, `${err.code}: ${err.message}`);
      return;
    }
    sendError(ws, id, -32603, err instanceof Error ? err.message : fallback);
  }
  const injectedProvider = options.provider;
  let activeResolved = resolvedProvider;
  let providerRegistry: ProviderRegistry = createRegistryFromSettings(settings, {
    homeDir,
  });
  let provider: LlmProvider =
    injectedProvider ??
    new RoleRoutingProvider(providerRegistry, {
      audit,
      isLockdown: () => lockdown.active,
    });
  memory.setEmbedder(async (text) =>
    embedTextWithRegistry(providerRegistry, text, {
      lockdown: lockdown.active,
      audit,
    })
  );
  let activeModel =
    options.model ??
    (injectedProvider ? process.env.VANTA_LLM_MODEL : undefined) ??
    resolvedProvider.model;
  const verifier =
    options.verifier === false
      ? undefined
      : options.verifier ??
        new Verifier({
          policy,
          workspaceRoot,
          skillValidator: (raw, folderName) => {
            const validated = validateSkillMarkdown(raw, folderName);
            return validated.ok
              ? { ok: true }
              : { ok: false, errors: validated.errors };
          },
        });
  const runtime = new AgentRuntime({
    workspaceRoot,
    model: activeModel,
    provider,
    policy,
    skills,
    memory,
    registry,
    verifier,
    snapshots,
    integrityGuard: {
      assertReady: () => {
        assertIntegrityReady("runtime");
      },
    },
    confinedShellBackend: false,
    onVerificationEvent: (event: VerificationEvent) => {
      broadcast("agent.verdict", { ...event });
      if (event.status === "fail" || event.status === "exhausted") {
        enqueueEvidence({
          source: "verify_fail",
          sessionId: event.sessionId,
          agentId: "runtime",
          failureClass: event.failureClass,
          summary: event.reasons.join("; ") || "Verification failed",
          toolName: event.toolName,
          trajectoryExcerpts: [
            {
              step: 1,
              kind: "gate_result",
              content: `VERIFY_FAIL ${event.toolName}: ${event.reasons.join("; ")}`,
            },
          ],
        });
      } else if (event.status === "post_check_fail") {
        enqueueEvidence({
          source: "post_check_fail",
          sessionId: event.sessionId,
          agentId: "runtime",
          failureClass: event.failureClass,
          summary: event.reasons.join("; ") || "Post-check failed",
          toolName: event.toolName,
          trajectoryExcerpts: [
            {
              step: 1,
              kind: "gate_result",
              content: `POST_CHECK_FAIL ${event.toolName}: ${event.reasons.join("; ")}`,
            },
          ],
        });
      }
    },
  });

  const consumeRelayedMessage = async (message: {
    id: string;
    toAgentId: string;
    origin: string;
    correlationId: string;
    payload: unknown;
    status: string;
  }): Promise<void> => {
    if (message.status !== "queued") return;
    const profile = agentStore.require(message.toAgentId);
    const sessionId = `relay_${message.id}`;
    await runtime.runTurn({
      sessionId,
      agentContext: contextForProfile({
        store: agentStore,
        profile,
        backendWorkspaceRoot: workspaceRoot,
        relay: {
          senderOrigin: message.origin,
          messageId: message.id,
          correlationId: message.correlationId,
        },
      }),
      userPrompt: relayPromptFor(message as never),
      settings,
      origin: message.origin,
      approvalSource: "agents.relay",
      requestApproval: (req) =>
        approvals.request({
          ...req,
          agentId: profile.id,
          sessionId,
          backend: approvalBackendForRequest(req.toolName, req.args),
          source: "agents.relay",
        }),
    });
    try {
      agentBus.ack(message.id, { agentId: message.toAgentId });
    } catch {
      // Delivery ack is best-effort after the relayed turn.
    }
  };

  const localBackend = new LocalBackend();
  await localBackend.init(workspaceRoot);
  const browserAutomation =
    options.browserAutomation ??
    new BrowserAutomation({
      workspaceRoot,
      getNetworkAllowlist: () => settings.network.allowlist,
    });
  const subagentBaseOptions =
    options.subagentOptions ?? subagentOptionsFromEnv() ?? {};
  const defenderRunner = createDefenderRunner({
    provider,
    model: activeModel,
    getProvider: () => provider,
    getModel: () => activeModel,
    parentPolicy: policy,
    verifier,
    workspaceRoot,
    integrityGuard: {
      assertReady: () => {
        assertIntegrityReady("defender");
      },
    },
  });
  const subagents = new SubagentManager(workspaceRoot, policy, {
    ...subagentBaseOptions,
    runner:
      subagentBaseOptions.runner ??
      (async (ctx) => {
        const raw = await defenderRunner(ctx);
        return ingestDefenderFindings({
          report: raw,
          parentPolicy: policy,
          verifier,
          sessionId: ctx.run.parentSessionId,
          agentId: "operator",
          subagentId: ctx.run.runId,
          workspaceRoot: ctx.run.workspacePath,
          regulatoryMode: settings.regulatory.enabled,
        });
      }),
    onLifecycle: (event) => {
      subagentBaseOptions.onLifecycle?.(event);
      if (event.type === "spawned") {
        broadcast("subagent.spawned", { subagent: event.record });
      } else if (event.type === "completed") {
        broadcast("subagent.completed", {
          subagent: event.record,
          report: event.report ?? null,
        });
      } else if (event.type === "killed") {
        broadcast("subagent.killed", { subagent: event.record });
      }
    },
  });

  const approvals = new ApprovalBroker({
    workspaceRoot,
    timeoutMs: options.approvalTimeoutMs ?? 300_000,
    blockedPathPatterns: () => policy.getSettings().blockedPathPatterns,
    redactionSecrets: () => redactionSecrets,
    store: approvalStore,
    guardInterceptor: {
      configured: guardConfigState.configured,
      configError: guardConfigState.error,
      client: guardClient,
      onDecision: (info) => {
        audit.append({
          sessionId: info.record.sessionId ?? "gateway",
          agentId: info.record.agentId ?? "operator",
          toolName: info.record.toolName,
          hookId: "vanta-guard",
          outcome:
            info.decision === "ALLOW_ONCE" || info.decision === "ALLOW_SESSION"
              ? "allow"
              : "block",
          code: `GUARD_${info.decision}`,
          reason: info.reason,
        });
      },
      onAbortTask: (info) => {
        const sid = info.sessionId ?? info.taskId;
        const st = sessionTurns.get(sid);
        if (st) {
          for (const controller of st.controllers) {
            controller.abort();
          }
        }
        const active = activeTurns.get(sid);
        if (active) {
          active.abort();
        }
        broadcast("guard.task_aborted", {
          taskId: info.taskId,
          sessionId: info.sessionId ?? null,
          agentId: info.agentId ?? null,
          reason: info.reason,
        });
      },
    },
    onRestartExpired: (record) => {
      audit.append({
        sessionId: record.sessionId,
        agentId: record.origin ?? "gateway",
        toolName: record.toolName,
        hookId: "approval",
        outcome: "block",
        code: "APPROVAL_EXPIRED",
        reason: "gateway_restarted",
      });
    },
    onRequest: (record) => {
      broadcast("approval.requested", { approval: record });
    },
    onResolved: (record) => {
      broadcast("approval.resolved", {
        approvalId: record.id,
        toolName: record.toolName,
        status: record.status,
        approved: record.status === "approved",
      });
      audit.append({
        sessionId: record.sessionId ?? "gateway",
        agentId: record.agentId ?? "operator",
        toolName: record.toolName,
        hookId: "approval",
        outcome: record.status === "approved" ? "allow" : "block",
        code:
          record.status === "approved"
            ? "APPROVAL_GRANTED"
            : record.status === "expired"
              ? "APPROVAL_TIMEOUT"
              : record.status === "cancelled"
                ? "APPROVAL_CANCELLED"
                : "APPROVAL_DENIED",
        reason: record.summary,
      });
    },
  });

  const activeTurns = new Map<string, AbortController>();

  interface SessionTurnState {
    tail: Promise<void>;
    controllers: Set<AbortController>;
  }

  const sessionTurns = new Map<string, SessionTurnState>();

  function getSessionTurnState(sessionId: string): SessionTurnState {
    let state = sessionTurns.get(sessionId);
    if (!state) {
      state = { tail: Promise.resolve(), controllers: new Set() };
      sessionTurns.set(sessionId, state);
    }
    return state;
  }

  function enqueueSessionTurn<T>(
    sessionId: string,
    run: (controller: AbortController) => Promise<T>
  ): Promise<T> {
    const state = getSessionTurnState(sessionId);
    const controller = new AbortController();
    state.controllers.add(controller);

    const previous = state.tail;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.tail = previous.then(
      () => gate,
      () => gate
    );

    const start = async (): Promise<T> => {
      activeTurns.set(sessionId, controller);
      try {
        return await run(controller);
      } finally {
        if (activeTurns.get(sessionId) === controller) {
          activeTurns.delete(sessionId);
        }
        state.controllers.delete(controller);
        release();
        if (
          state.controllers.size === 0 &&
          sessionTurns.get(sessionId) === state
        ) {
          sessionTurns.delete(sessionId);
        }
      }
    };

    return previous.then(start, start);
  }

  function cancelSessionTurns(sessionId: string): boolean {
    const state = sessionTurns.get(sessionId);
    let cancelled = false;
    if (state) {
      for (const controller of state.controllers) {
        if (!controller.signal.aborted) {
          controller.abort();
          cancelled = true;
        }
      }
      return cancelled;
    }
    const controller = activeTurns.get(sessionId);
    if (controller && !controller.signal.aborted) {
      controller.abort();
      return true;
    }
    return false;
  }

  function cancelledTurnResult(): RunTurnResult {
    return {
      output: CANCELLED_TURN_OUTPUT,
      cancelled: true,
      stopReason: "cancelled",
      blockedTools: [],
    };
  }

  const maxPayload = options.maxPayload ?? DEFAULT_WS_MAX_PAYLOAD;
  if (!Number.isInteger(maxPayload) || maxPayload < 1) {
    throw new Error("Gateway maxPayload must be a positive integer.");
  }

  let readHttpHealth: () => Record<string, unknown> = () => ({
    ok: true,
    status: "starting",
    timestamp: new Date().toISOString(),
  });

  const authorizedUpgrades = new WeakSet<http.IncomingMessage>();
  const ticketAgentIds = new WeakMap<http.IncomingMessage, string>();

  function originDecisionFor(req: http.IncomingMessage) {
    return evaluateOrigin(readOriginHeader(req.headers), allowedOrigins);
  }

  function rejectOrigin(
    req: http.IncomingMessage,
    surface: "websocket" | "ticket" | "bots" | "desk"
  ): void {
    const origin = readOriginHeader(req.headers) ?? "";
    try {
      audit.append({
        sessionId: "gateway",
        agentId: "gateway",
        toolName: surface === "bots" ? "bots.http" : surface === "ticket" ? "auth.ticket" : "websocket.upgrade",
        hookId: "origin",
        outcome: "block",
        code: "ORIGIN_REJECTED",
        reason: `Rejected Origin '${origin}'`,
      });
    } catch {
      // Best-effort audit; the request is still rejected.
    }
    console.error(
      `[Vanta Prime] Rejected ${surface} request from disallowed Origin '${origin}'`
    );
  }

  function writeJson(
    res: http.ServerResponse,
    status: number,
    payload: object,
    extraHeaders: Record<string, string> = {}
  ): void {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    });
    res.end(body);
  }

  const botResources = new BotResources({
    pendingApprovals: (id) =>
      approvals.list().filter((a) => a.agentId === id && a.status === "pending").map((a) => a.id),
    store: agentStore,
    policy,
    runtime,
    skills,
    registry,
    verifier,
    route: (profile, onSelection) => {
      if (injectedProvider) return injectedProvider;
      const { agent, metadata } = profile;
      const role = agent.model?.role ?? "chat";
      if (role !== "chat" && role !== "vision")
        throw new Error("Invalid completion role");
      const scoped = createRegistryFromSettings(settings, { homeDir });
      const chain = scoped.chainFor(role);
      const first = agent.model?.providerId ?? chain[0];
      const targets = [
        first,
        ...metadata.modelSettings.fallbacks.map((t) => t.providerId),
      ];
      if (
        targets.some((id) => !chain.includes(id) || !scoped.get(id)?.roles.includes(role))
      )
        throw new Error("Unavailable provider");
      scoped.setFallbackChain(role, [...new Set(targets)]);
      const models = new Map(
        metadata.modelSettings.fallbacks.map((t) => [t.providerId, t.modelId])
      );
      models.set(first, agent.model?.modelId ?? scoped.get(first)?.model ?? activeModel);
      const routed = new RoleRoutingProvider(scoped, {
        audit,
        isLockdown: () => lockdown.active,
        agentId: agent.id,
        botRoute: { role, models, onSelection },
      });
      return { id: first, complete: (req) => routed.complete(req) };
    },
    integrity: () => assertIntegrityReady("bot"),
    embedder: (text) =>
      embedTextWithRegistry(providerRegistry, text, { lockdown: lockdown.active, audit }),
    workflow: () => ({
      workspaceRoot,
      policy,
      audit,
      verifier: workflowVerifier,
      isLockdownActive: () => lockdown.active,
    }),
  });
  const extension = botHandlers(agentStore.bots, botResources);
  const deskConfigState = parseDeskConfig(options.desk);
  const deskClient =
    deskConfigState.configured && deskConfigState.config
      ? new DeskClient(deskConfigState.config, options.deskFetch)
      : null;
  const deskService = {
    state: deskConfigState,
    client: deskClient,
    assertIntegrity: () => assertIntegrityReady("desk"),
  };
  const httpServer = http.createServer((req, res) => {
    const url = req.url ?? "/";
    const pathname = url.split("?")[0];
    if (req.method === "GET" && pathname === "/health") {
      const payload = readHttpHealth();
      const body = JSON.stringify(payload);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    }

    const inboundMatch = pathname.match(
      /^\/channels\/([a-z0-9][a-z0-9._-]{0,127})\/inbound$/
    );
    if (req.method === "POST" && inboundMatch) {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 1_048_576) chunks.push(chunk);
      });
      req.on("end", () => {
        void (async () => {
          if (total > 1_048_576) {
            writeJson(res, 413, { error: "Payload too large" });
            return;
          }
          const manager = channelRuntime.manager;
          if (!manager) {
            writeJson(res, 503, { error: "Channel manager is not ready" });
            return;
          }
          try {
            const result = await manager.ingestInbound({
              channelId: inboundMatch[1]!,
              rawBody: Buffer.concat(chunks).toString("utf8"),
              headers: req.headers as Record<string, string | string[] | undefined>,
            });
            if (result.challenge) {
              writeJson(res, 200, { challenge: result.challenge });
              return;
            }
            if (result.ping) {
              writeJson(res, 200, { type: 1 });
              return;
            }
            writeJson(res, 200, {
              ok: true,
              channelId: result.channelId,
              origin: result.origin,
            });
          } catch (err: unknown) {
            const code = err instanceof ChannelError ? err.code : "CHANNEL_INBOUND_DENIED";
            const status = code === "INTEGRITY_LOCKDOWN" ? 423 : 401;
            writeJson(res, status, {
              error: err instanceof Error ? err.message : "Inbound channel rejected",
              code,
            });
          }
        })();
      });
      return;
    }

    const botRequest = pathname.startsWith("/api/bots/v1/");
    const deskRequest = pathname.startsWith("/api/desk/");
    const guardRequest = pathname.startsWith("/api/guard/");
    if (pathname === "/auth/ticket" || botRequest || deskRequest || guardRequest) {
      const origin = readOriginHeader(req.headers);
      const cors = corsHeadersForOrigin(origin, allowedOrigins);
      const decision = originDecisionFor(req);
      if (!decision.allowed) {
        rejectOrigin(req, botRequest ? "bots" : deskRequest ? "desk" : "ticket");
        writeJson(res, 403, { error: "Forbidden" }, { vary: "Origin" });
        return;
      }
      if (botRequest) cors["access-control-allow-methods"] = "GET, POST, PATCH, OPTIONS";
      if (deskRequest) cors["access-control-allow-methods"] = "GET, POST, OPTIONS";
      if (guardRequest) cors["access-control-allow-methods"] = "GET, OPTIONS";
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors);
        res.end();
        return;
      }
      if (!botRequest && !deskRequest && !guardRequest && req.method !== "POST") {
        writeJson(res, 405, { error: "Method not allowed" }, cors);
        return;
      }
      const provided = extractBearerToken({
        headers: req.headers as Record<string, unknown>,
      });
      if (!tokenMatches(provided, token)) {
        writeJson(res, 401, { error: "Unauthorized" }, cors);
        return;
      }
      if (deskRequest) {
        void handleDeskHttp(req, deskService, (status, body) =>
          writeJson(res, status, body, cors)
        );
        return;
      }
      if (guardRequest) {
        void handleGuardHttp(req, guardService, (status, body) =>
          writeJson(res, status, body, cors)
        );
        return;
      }
      if (botRequest) {
        if (req.method === "GET" && req.url?.startsWith("/api/bots/v1/events?")) {
          const ids = new Set(new URLSearchParams(req.url.split("?")[1]).getAll("botId"));
          try {
            assertIntegrityReady("botActivity.list");
            for (const id of ids) agentStore.bots.get(id);
          } catch {
            writeJson(res, 400, { error: "Invalid subscription" }, cors);
            return;
          }
          res.writeHead(200, {
            ...cors,
            "content-type": "text/event-stream",
            "cache-control": "no-store",
          });
          res.write(": ready\n\n");
          const notify = (id: string | null) => {
            if (id === null) {
              res.end();
              return;
            }
            if ((!id || ids.has(id)) && !res.write("data: " + JSON.stringify(id) + "\n\n"))
              res.end();
          };
          botResources.listeners.add(notify);
          res.on("close", () => botResources.listeners.delete(notify));
          return;
        }
        void handleBotHttp(req, extension, assertIntegrityReady, (status, body) => writeJson(res, status, body, cors));
        return;
      }
      const chunks: Buffer[] = [];
      let received = 0;
      let overflow = false;
      req.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > 8 * 1024) {
          overflow = true;
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (overflow) {
          writeJson(res, 413, { error: "Ticket request body exceeds 8KB." }, cors);
          return;
        }
        let agentId: string | undefined;
        if (chunks.length > 0) {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              agentId?: unknown;
            };
            if (typeof parsed.agentId === "string" && parsed.agentId.trim()) {
              agentId = parsed.agentId.trim();
            }
          } catch {
            writeJson(res, 400, { error: "Ticket request body must be JSON." }, cors);
            return;
          }
        }
        if (agentId) {
          if (!AGENT_ID_REGEX.test(agentId) || !agentStore.get(agentId)) {
            writeJson(res, 400, { error: "Ticket agentId must be an existing agent slug." }, cors);
            return;
          }
        }
        const issued = tickets.issue(Date.now(), agentId);
        writeJson(res, 200, issued, cors);
      });
      return;
    }

    // Gateway routes always win; only unclaimed paths reach the console files.
    if (serveStaticUi(req, res, uiDistDir)) return;

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload,
    handleProtocols(protocols) {
      if (protocols.has(ACP_WS_PROTOCOL)) return ACP_WS_PROTOCOL;
      return false;
    },
    verifyClient(info, done) {
      const req = info.req;
      const decision = originDecisionFor(req);
      if (!decision.allowed) {
        rejectOrigin(req, "websocket");
        done(false, 403, "Forbidden");
        return;
      }

      const ticket = extractTicket({
        headers: req.headers as Record<string, unknown>,
        url: req.url,
      });
      if (ticket !== undefined) {
        const consumed = tickets.consumeRecord(ticket);
        if (!consumed) {
          done(false, 401, "Unauthorized");
          return;
        }
        if (consumed.agentId) {
          ticketAgentIds.set(req, consumed.agentId);
        }
        authorizedUpgrades.add(req);
        done(true);
        return;
      }

      const bearer = extractBearerToken({
        headers: req.headers as Record<string, unknown>,
      });
      if (bearer !== undefined) {
        if (!tokenMatches(bearer, token)) {
          done(false, 401, "Unauthorized");
          return;
        }
        authorizedUpgrades.add(req);
        done(true);
        return;
      }

      const queryToken = extractQueryToken(req);
      if (queryToken !== undefined) {
        warnLegacyQueryToken();
        if (!tokenMatches(queryToken, token)) {
          done(false, 401, "Unauthorized");
          return;
        }
        authorizedUpgrades.add(req);
        done(true);
        return;
      }

      done(false, 401, "Unauthorized");
    },
  });
  const connectionOrigins = new WeakMap<WebSocket, CallerOrigin>();
  const connectionAgentIds = new WeakMap<WebSocket, string>();

  function originFor(ws: WebSocket): CallerOrigin {
    return connectionOrigins.get(ws) ?? "operator";
  }

  function authenticatedAgentIdFor(
    ws: WebSocket,
    params: Record<string, unknown>
  ): string | undefined {
    const bound = connectionAgentIds.get(ws);
    const requested =
      typeof params.agentId === "string" ? params.agentId.trim() : "";
    if (bound) {
      if (requested && requested !== bound) {
        return undefined;
      }
      return bound;
    }
    return requested || undefined;
  }

  channelRuntime.manager = new ChannelManager({
    workspaceRoot,
    settings: () => settings,
    policy,
    audit,
    isLockdown: () => lockdown.active,
    homeDir,
    channelsPath: options.channelsPath,
    fetch: options.channelFetch,
    requestApproval: (request) =>
      approvals.request({
        toolName: request.toolName,
        args: request.args,
        summary: request.summary,
        riskLevel: request.riskLevel,
        agentId: "operator",
        sessionId: "gateway",
        backend: "local",
        source: "channels.send",
        argsSha256: request.argsSha256,
      }),
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", (err) => reject(err));
    httpServer.listen(port, host, () => resolve());
  });

  const address = httpServer.address();
  const actualPort =
    typeof address === "object" && address !== null ? address.port : port;

  // The console served from this address must be able to connect back to it.
  const ownOrigin = normalizeOrigin(
    `http://${host.includes(":") ? `[${host}]` : host}:${actualPort}`
  );
  if (ownOrigin && !isWildcardHost(host)) allowedOrigins.push(ownOrigin);

  function send(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ jsonrpc: "2.0", ...payload }));
    }
  }

  function sendResult(ws: WebSocket, id: string | number | null | undefined, result: unknown): void {
    if (id === undefined) return;
    const trace = rpcTrace.getStore();
    if (
      trace &&
      result &&
      typeof result === "object" &&
      "ok" in result &&
      (result as { ok?: unknown }).ok === false
    ) {
      trace.status = "denied";
    }
    send(ws, { id, result });
  }

  function sendError(
    ws: WebSocket,
    id: string | number | null | undefined,
    code: number,
    message: string
  ): void {
    const trace = rpcTrace.getStore();
    if (trace) {
      trace.status = statusForRpcError(code, message);
    }
    send(ws, { id: id ?? null, error: { code, message } });
  }

  function sendObservabilityError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown,
    fallback: string
  ): void {
    if (isObservabilityError(err)) {
      sendError(ws, id, -32602, `${err.code}: ${err.message}`);
      return;
    }
    sendError(ws, id, -32603, err instanceof Error ? err.message : fallback);
  }

  function sendPluginError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown
  ): void {
    if (isPluginError(err)) {
      sendResult(ws, id, { ok: false, code: err.code, error: err.message });
      return;
    }
    sendError(
      ws,
      id,
      -32603,
      err instanceof Error ? err.message : "Plugin operation failed."
    );
  }

  function parseApprovedPermissions(value: unknown): Partial<PluginPermissions> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const input = value as Record<string, unknown>;
    const filesystem =
      input.filesystem === "workspace-ro" ||
      input.filesystem === "workspace-rw" ||
      input.filesystem === "none"
        ? input.filesystem
        : undefined;
    return {
      capabilities: Array.isArray(input.capabilities)
        ? (input.capabilities.filter((item): item is string => typeof item === "string") as PluginPermissions["capabilities"])
        : [],
      network: Array.isArray(input.network)
        ? input.network.filter((item): item is string => typeof item === "string")
        : [],
      secrets: Array.isArray(input.secrets)
        ? input.secrets.filter((item): item is string => typeof item === "string")
        : [],
      ...(filesystem ? { filesystem } : {}),
    };
  }

  function broadcast(
    event: string,
    params: Record<string, unknown>,
    receives: (client: WebSocket) => boolean = () => true
  ): void {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      method: "event",
      params: { event, ...params },
    });
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN && receives(client)) client.send(payload);
    }
  }

  /**
   * Sends one audit row to operator connections only. Agent-bound and ACP
   * connections do not receive a live feed of everyone's activity. The row is
   * `entry`, because every event already uses `event` for its name.
   */
  function broadcastAuditRow(row: AuditEventRow): void {
    const entry = redactSettingsValue(row, redactionSecrets) as AuditEventRow;
    // Hashes are not secrets, and masking them would break chain inspection.
    entry.prevHash = row.prevHash;
    entry.entryHash = row.entryHash;
    if (row.evidenceSha256) entry.evidenceSha256 = row.evidenceSha256;
    broadcast(
      "audit.appended",
      { entry },
      (client) => originFor(client) === "operator" && !connectionAgentIds.has(client)
    );
  }

  function currentIntegrityStatus(): IntegrityCheckResult {
    if (lockdown.active) {
      return {
        ...lastIntegrity,
        ok: false,
        lockdown,
      };
    }
    return lastIntegrity;
  }

  readHttpHealth = () => {
    const integrity = currentIntegrityStatus();
    return {
      ok: !lockdown.active,
      status: lockdown.active ? "integrity_lockdown" : "ok",
      lockdown,
      integrity,
      guard: publicGuardSummary(guardConfigState),
      timestamp: new Date().toISOString(),
    };
  };

  function enterLockdown(result: IntegrityCheckResult): void {
    if (lockdown.active) {
      lastIntegrity = { ...result, ok: false, lockdown };
      return;
    }
    lockdown = result.lockdown.active
      ? result.lockdown
      : {
          active: true,
          reason: result.lockdown.reason || "Integrity verification failed",
          detectedAt: new Date().toISOString(),
          ...(result.brokenAtId !== null
            ? { auditBrokenAtId: result.brokenAtId }
            : {}),
          ...(result.badSourceIds.length > 0
            ? { badSourceIds: result.badSourceIds }
            : {}),
        };
    lastIntegrity = { ...result, ok: false, lockdown };
    try {
      audit.append({
        sessionId: "gateway",
        agentId: "integrity",
        toolName: "integrity.check",
        hookId: "integrity",
        outcome: "block",
        code: "INTEGRITY_LOCKDOWN",
        reason: lockdown.reason,
      });
    } catch {
      // Best-effort: the audit database may already be unwritable.
    }
    broadcast("integrity.lockdown", { lockdown });
    void persistentDriver?.pauseAll("operator_paused");
    void generalSubagents?.killAll("integrity_lockdown", "integrity");
    void probeRunner?.killAll("integrity_lockdown");
    void subagents.teardownAll();
  }

  function evaluateIntegrity(): IntegrityCheckResult {
    const result = runIntegrityChecks({ audit, registry });
    lastIntegrity = result;
    if (!result.ok) enterLockdown(result);
    return currentIntegrityStatus();
  }

  function assertIntegrityReady(_reason: string): void {
    const status = lockdown.active ? currentIntegrityStatus() : evaluateIntegrity();
    if (!status.ok || lockdown.active) {
      throw new Error(integrityLockdownMessage(lockdown.active ? lockdown : status.lockdown));
    }
  }

  evaluateIntegrity();

  const integrityIntervalMs =
    options.integrityCheckIntervalMs ?? DEFAULT_INTEGRITY_CHECK_INTERVAL_MS;
  let integrityTimer: ReturnType<typeof setInterval> | undefined;
  if (Number.isFinite(integrityIntervalMs) && integrityIntervalMs > 0) {
    integrityTimer = setInterval(() => {
      try {
        evaluateIntegrity();
      } catch {
        // Keep the timer alive even if a scan throws.
      }
    }, integrityIntervalMs);
    integrityTimer.unref();
  }

  function persistSettings(
    next: VantaSecuritySettings,
    toolName: "settings.setCapability" | "settings.update"
  ): void {
    const result = commitAuditedSettingsChange({
      audit,
      persist: (value) => {
        store.saveSync(value);
      },
      before: settings,
      after: next,
      toolName,
      secrets: redactionSecrets,
      sessionId: "gateway",
      agentId: "operator",
    });
    if (!result.changed) return;
    settings = next;
    policy.updateSettings(next);
  }

  function providersChanged(
    before: VantaSecuritySettings,
    after: VantaSecuritySettings
  ): boolean {
    return JSON.stringify(before.providers) !== JSON.stringify(after.providers);
  }

  function reloadActiveProvider(next: VantaSecuritySettings): void {
    if (injectedProvider) return;
    activeResolved = resolveGatewayProvider(next, {
      llmBaseUrl: options.llmBaseUrl,
      llmApiKey: options.llmApiKey,
      model: options.model,
      homeDir,
    });
    if (activeResolved.apiKey) {
      if (!redactionSecrets.includes(activeResolved.apiKey)) {
        redactionSecrets.push(activeResolved.apiKey);
      }
      policy.addRedactionSecrets([activeResolved.apiKey]);
    }
    providerRegistry = createRegistryFromSettings(next, { homeDir });
    provider = new RoleRoutingProvider(providerRegistry, {
      audit,
      isLockdown: () => lockdown.active,
    });
    activeModel = options.model ?? activeResolved.model;
    runtime.setProvider(provider);
    runtime.setModel(activeModel);
  }

  function parsePromptImages(params: Record<string, unknown>): ChatContentPart[] {
    const limits = settings.providers.multimodal;
    const parts: ChatContentPart[] = [];
    const rawImages = Array.isArray(params.images) ? params.images : [];
    const rawParts = Array.isArray(params.parts) ? params.parts : [];
    const candidates = [...rawImages, ...rawParts];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        continue;
      }
      const row = candidate as Record<string, unknown>;
      if (row.type === "text" && typeof row.text === "string") {
        parts.push({ type: "text", text: row.text });
        continue;
      }
      const pathValue =
        typeof row.path === "string"
          ? row.path
          : typeof row.imagePath === "string"
            ? row.imagePath
            : undefined;
      const dataUri =
        typeof row.dataUri === "string"
          ? row.dataUri
          : typeof row.image === "string"
            ? row.image
            : undefined;
      if (!pathValue && !dataUri && row.type !== "image") continue;
      const validated = pathValue
        ? validateImageFile(
            workspaceRoot,
            pathValue,
            settings.blockedPathPatterns,
            limits
          )
        : validateImageDataUri(String(dataUri ?? ""), limits);
      const auditRecord = toImageAuditRecord(validated);
      audit.append({
        sessionId: "gateway",
        agentId: "operator",
        toolName: "chat.image",
        hookId: "providers",
        outcome: "allow",
        code: "PROVIDER_IMAGE_ACCEPTED",
        reason: `imageSha256=${auditRecord.imageSha256} mimeType=${auditRecord.mimeType} bytes=${auditRecord.byteSize}`,
        evidenceSha256: auditRecord.imageSha256,
      });
      parts.push({
        type: "image",
        mimeType: validated.mimeType,
        imageSha256: validated.imageSha256,
        byteSize: validated.byteSize,
        dataUri: imageToDataUri(validated),
        ...(validated.path ? { path: validated.path } : {}),
      });
    }
    return parts;
  }

  const scheduler = new CronScheduler(
    workspaceRoot,
    policy,
    async (job) => {
      const jobSettings: VantaSecuritySettings = {
        ...settings,
        regulatory: effectiveRegulatory(settings.regulatory, job.regulatoryMode),
      };
      const sessionId = `cron_${job.id}`;
      const cronProfile = agentStore.require("cron");
      const result = await enqueueSessionTurn(sessionId, async (controller) => {
        if (controller.signal.aborted) {
          return cancelledTurnResult();
        }
        assertIntegrityReady("cron");
        return runtime.runTurn({
          sessionId,
          agentContext: contextForProfile({
            store: agentStore,
            profile: cronProfile,
            backendWorkspaceRoot: workspaceRoot,
          }),
          userPrompt: job.prompt,
          settings: jobSettings,
          approvalSource: "cron.execute",
          origin: "cron",
          omitTools: ["subagent_spawn"],
          signal: controller.signal,
          requestApproval: (req) =>
            approvals.request({
              ...req,
              agentId: "cron",
              sessionId,
              backend: approvalBackendForRequest(req.toolName, req.args),
              source: "cron.execute",
              signal: controller.signal,
            }),
          onTextDelta: (delta) => {
            broadcast("agent.delta", { sessionId, delta });
          },
        });
      });
      return result.output;
    },
    async (channel, message, recipient) => {
      if (channel === "web" || channel === "ui" || channel === "console") {
        broadcast("cron.delivery", {
          channel,
          recipient: recipient ?? null,
          message,
          deliveredAt: new Date().toISOString(),
        });
        return;
      }
      const manager = channelRuntime.manager;
      if (!manager?.get(channel)) {
        throw new Error(`Unknown external channel '${channel}'.`);
      }
      if (!recipient) {
        throw new Error(`External channel '${channel}' requires a recipient.`);
      }
      const receipt = await manager.send({
        channelId: channel,
        recipient,
        text: message,
        sessionId: "cron",
        agentId: "cron",
      });
      return {
        receiptId: receipt.id,
        host: manager.get(channel)?.outboundHost,
        httpStatus: receipt.httpStatus,
        messageSha256: receipt.messageSha256,
      };
    },
    {
      dbPath: memoryDbPath,
      audit,
      isLockdownActive: () => lockdown.active,
      getValidatedSources: () => {
        const fromRegistry = registryValidatedSources();
        return fromRegistry.length > 0
          ? fromRegistry
          : settings.regulatory.validatedSources;
      },
      regulatoryFloor: () => settings.regulatory.enabled,
      approval: (req) =>
        approvals.request({
          toolName: req.toolName,
          args: req.args,
          summary: req.summary,
          riskLevel: req.riskLevel,
          agentId: req.agentId ?? "cron",
          sessionId: req.sessionId ?? "cron",
          backend: approvalBackendForRequest(req.toolName, req.args),
          source: "scheduler",
        }),
    }
  );
  generalSubagents = new GeneralSubagentManager({
    workspaceRoot,
    policy,
    audit,
    parentRuntime: runtime,
    memory,
    skills,
    localBackend,
    approvals,
    verifier,
    captureFailureEvidence: (input) => captureFailureEvidence(evidenceServices, input),
    docker: subagentBaseOptions.docker,
    getProvider: () => provider,
    getModel: () => activeModel,
    isLockdownActive: () => lockdown.active,
    broadcast,
    getConcurrencySlots: () => persistentDriver?.activeConcurrencySlots() ?? 1,
    chargeParent: ({ parentRunId, tokens, activeMs }) => {
      persistentDriver?.chargeSubagentUsage(parentRunId, tokens, activeMs);
    },
  });
  generalSubagents.recoverOnBoot();

  const probeStarted = new Set<string>();
  probeRunner = new ProbeRunner({
    workspaceRoot,
    docker: subagentBaseOptions.docker,
    isLockdownActive: () => lockdown.active,
    defaultProfile: "local",
    scrubFn: (text) => scrubSecrets(text),
    onUpdated: (run) => {
      broadcast("improve.probe.updated", { probe: run });
      if (run.status === "running" && !probeStarted.has(run.probeId)) {
        probeStarted.add(run.probeId);
        audit.append({
          sessionId: "gateway",
          agentId: "operator",
          toolName: "improve.probe.run",
          hookId: "improve",
          outcome: "allow",
          code: "IMPROVE_PROBE_STARTED",
          reason: JSON.stringify({
            probeId: run.probeId,
            isolation: run.isolation,
            profile: run.profile,
          }),
        });
      }
    },
  });
  probeRunner.recoverOnBoot();

  if (verifier) {
    promotionManager = new PromotionManager({
      workspaceRoot,
      candidates: candidateManager,
      snapshots,
      verifier,
      audit,
      getProbe: (probeId) => probeRunner?.status(probeId) ?? null,
      isLockdownActive: () => lockdown.active,
      onUpdated: (promotion) => {
        broadcast("improve.promotion.updated", { promotion });
      },
    });
  }

  persistentDriver = new PersistentDriver({
    workspaceRoot,
    runtime,
    policy,
    audit,
    approvals,
    localBackend,
    memory,
    skills,
    getProvider: () => provider,
    getModel: () => activeModel,
    verifier,
    evidenceStore,
    captureFailureEvidence: (input) => captureFailureEvidence(evidenceServices, input),
    flushEvidence,
    getSettings: () => settings,
    isLockdownActive: () => lockdown.active,
    broadcast,
    killSessionSubagents: (sessionId, reason) =>
      generalSubagents!.killForSession(sessionId, reason),
    killAllSubagents: async (reason) => {
      await generalSubagents?.killAll(
        reason,
        "gateway",
        reason === "gateway_restarted" ? "SUBAGENT_KILLED_RESTART" : "SUBAGENT_KILLED"
      );
    },
    snapshots,
  });
  persistentDriver.recoverOnBoot();

  const workflowVerifier =
    verifier ??
    new Verifier({
      policy,
      workspaceRoot,
    });
  vcsService = new VcsService({
    workspaceRoot,
    policy,
    audit,
    snapshots,
    isLockdownActive: () => lockdown.active,
    requestApproval: (request) =>
      approvals.request({
        toolName: request.toolName,
        args: request.args,
        summary: request.summary,
        riskLevel: request.riskLevel,
        agentId: "operator",
        sessionId: "gateway",
        backend: "local",
        source: "vcs",
        capability: request.capability,
        diffPreview: request.diffPreview,
        argsSha256: request.argsSha256,
      }),
  });
  workflowRunner = new WorkflowRunner({
    checkPath: (target) => {
      assertAgentWorkspacePath(agentStore.require("primary"), target, {
        peerWorkspaceRoots: peerWorkspaceRoots(agentStore, "primary"),
      });
    },
    workspaceRoot,
    policy,
    audit,
    verifier: workflowVerifier,
    snapshots,
    vcs: vcsService,
    isLockdownActive: () => lockdown.active,
    requestApproval: (request) =>
      approvals.request({
        toolName: request.toolName,
        args: request.args,
        summary: request.summary,
        riskLevel: request.riskLevel,
        agentId: "operator",
        sessionId: "gateway",
        backend: "local",
        source: "workflows.run",
      }),
  });

  scheduler.startAll();

  const mediaGenerate = new MediaGenerateService({
    workspaceRoot,
    settings: () => settings,
    policy,
    audit,
    store: artifactStore,
    registry: () => providerRegistry,
    verifier,
    isLockdown: () => lockdown.active,
    requestApproval: (request) =>
      approvals.request({
        toolName: request.toolName,
        args: request.args,
        summary: request.summary,
        riskLevel: request.riskLevel,
        agentId: "operator",
        sessionId: "gateway",
        backend: "local",
        source: "media.generate",
      }),
  });
  bindMediaGenerateHost((request) =>
    mediaGenerate.generate(request, { skipPolicy: true })
  );

  registerCoreTools(runtime, localBackend, browserAutomation, {
    skills,
    memory,
    scheduler,
    subagents,
    generalSubagents,
    requestApproval: (request) => approvals.request(request),
    isRegulatoryMode: () => settings.regulatory.enabled,
    onCronChanged: () => broadcast("cronChanged", { jobs: scheduler.listJobs() }),
    getNetworkAllowlist: () => settings.network.allowlist,
    webFetch: options.webFetch,
    snapshots,
    workspaceRoot,
    verifier,
    policy,
    evidenceStore,
    lessonsStore,
    audit,
    skillValidator: (raw, folderName) => {
      const validated = validateSkillMarkdown(raw, folderName);
      return validated.ok ? { ok: true } : { ok: false, errors: validated.errors };
    },
    mediaGenerate,
  });
  registerSkillTools(runtime, {
    skills,
    policy,
    isRegulatoryMode: () => settings.regulatory.enabled,
  });
  registerDeskTools(runtime, deskClient);
  const pluginBindings = createPluginBindingState();
  const syncPlugins = (): void => {
    syncPluginRuntimeBindings({
      runtime,
      policy,
      plugins,
      state: pluginBindings,
    });
  };
  syncPlugins();

  snapshotTakenHook = (snapshot) => {
    broadcast("snapshot.taken", { snapshot });
  };

  function nextSourceId(): string {
    let max = 100;
    for (const source of registry.listSources()) {
      const match = /^SRC-(\d+)$/.exec(source.id);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `SRC-${String(max + 1).padStart(3, "0")}`;
  }

  function registryValidatedSources(): ValidatedSource[] {
    return registry.listSources().map((s) => ({
      id: s.id,
      title: s.title,
      uri: s.uri,
      sha256: s.sha256,
      approvedBy: s.approvedBy,
      approvedAt: s.approvedAt,
    }));
  }

  async function authorizeOperatorAction(
    toolName: string,
    requiredCapability: CapabilityKey,
    args: Record<string, unknown>
  ): Promise<
    | { allowed: true; args: Record<string, unknown> }
    | { allowed: false; reason: string }
  > {
    const verdict = await policy.evaluate({
      agentId: "operator",
      sessionId: "gateway",
      toolName,
      requiredCapability,
      args,
      backend: "local",
      regulatoryMode: settings.regulatory.enabled,
    });
    if (verdict.action === "block") {
      return {
        allowed: false,
        reason: verdict.blockedBy?.reason ?? "Blocked by policy",
      };
    }
    if (verdict.action === "require_approval") {
      const approval = verdict.approval;
      if (!approval) {
        return { allowed: false, reason: "Operator approval required" };
      }
      const ok = await approvals.request({
        toolName,
        args: verdict.args,
        summary: approval.summary,
        riskLevel: approval.riskLevel,
        agentId: "operator",
        sessionId: "gateway",
        backend: "local",
        source: toolName,
      });
      if (!ok) return { allowed: false, reason: "Approval denied or timed out" };
    }
    return { allowed: true, args: verdict.args };
  }

  function schedulerGateContext() {
    return {
      agentId: "operator",
      sessionId: "gateway",
      regulatoryMode: settings.regulatory.enabled,
    };
  }

  function parseDeliverTo(
    value: unknown
  ): { channelId: string; recipient: string } | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const channelId = typeof record.channelId === "string" ? record.channelId.trim() : "";
    const recipient = typeof record.recipient === "string" ? record.recipient.trim() : "";
    if (!channelId || !recipient) return undefined;
    return { channelId, recipient };
  }

  async function saveOperatorSkill(
    ws: WebSocket,
    id: string | number | null | undefined,
    params: Record<string, unknown>
  ): Promise<void> {
    const name = typeof params.name === "string" ? params.name.trim() : "";
    const content = typeof params.content === "string" ? params.content : "";
    if (!name || !content) {
      sendError(ws, id, -32602, "name and content are required.");
      return;
    }
    if (!SKILL_NAME_REGEX.test(name)) {
      sendResult(ws, id, {
        saved: false,
        code: "SKILL_VALIDATION_FAILED",
        blockedReason: "Must be lowercase alphanumeric with hyphens",
      });
      return;
    }

    const draft = await skills.validateDraft(name, content);
    if (!draft.ok) {
      sendResult(ws, id, {
        saved: false,
        code: "SKILL_VALIDATION_FAILED",
        blockedReason: draft.errors.join(" "),
        errors: draft.errors,
      });
      return;
    }

    let frontmatter;
    try {
      frontmatter = parseSkillMarkdown(content).frontmatter;
    } catch (err: unknown) {
      sendResult(ws, id, {
        saved: false,
        code: "SKILL_VALIDATION_FAILED",
        blockedReason:
          err instanceof Error ? err.message : "Invalid skill content",
      });
      return;
    }

    const relPath = path.join("skills", name, "SKILL.md");
    const gate = await authorizeOperatorAction("skill_write", "skills.selfModify", {
      path: relPath,
      name,
      content,
    });
    if (!gate.allowed) {
      sendResult(ws, id, {
        saved: false,
        blockedReason: gate.reason,
        code: gate.reason.toLowerCase().includes("approval")
          ? "APPROVAL_DENIED"
          : "POLICY_DENIED",
      });
      return;
    }

    if (!verifier) {
      const reason =
        "Self-modification requires a VERIFY_PASS ticket bound to the proposal args digest.";
      audit.append({
        sessionId: "gateway",
        agentId: originFor(ws),
        toolName: "skill_write",
        hookId: "self-modify-gate",
        outcome: "block",
        code: "SELF_MODIFY_UNVERIFIED",
        reason,
      });
      sendResult(ws, id, {
        saved: false,
        code: "SELF_MODIFY_UNVERIFIED",
        blockedReason: reason,
      });
      return;
    }

    const proposalArgs = { name, content };
    const proposal = createProposal({
      sessionId: "gateway",
      origin: originFor(ws),
      toolName: "skill_write",
      args: proposalArgs,
    });
    const proposalEvidence = verifier.persistProposal(proposal);
    audit.append({
      sessionId: "gateway",
      agentId: originFor(ws),
      toolName: "skill_write",
      hookId: "verify",
      outcome: "allow",
      code: "PROPOSAL_CREATED",
      reason: `Proposal ${proposal.id} created`,
      evidenceSha256: proposalEvidence,
    });

    const verdict = await verifier.verify(
      proposal,
      {
        name: "skill_write",
        requiredCapability: "skills.selfModify",
        verify(args) {
          if (typeof args.name !== "string" || !SKILL_NAME_REGEX.test(args.name)) {
            return { passed: false, reason: "Must be lowercase alphanumeric with hyphens" };
          }
          if (typeof args.content !== "string" || args.content.trim().length === 0) {
            return { passed: false, reason: "Argument 'content' must be a non-empty string." };
          }
          return { passed: true };
        },
      },
      {
        sessionId: "gateway",
        agentId: originFor(ws),
        origin: originFor(ws),
        workspaceRoot,
        regulatoryMode: settings.regulatory.enabled,
        backend: "local",
        requiredCapability: "skills.selfModify",
        approvalSatisfied: true,
      }
    );

    if (verdict.status !== "pass") {
      audit.append({
        sessionId: "gateway",
        agentId: originFor(ws),
        toolName: "skill_write",
        hookId: "verify",
        outcome: "block",
        code: "VERIFY_FAIL",
        reason: verdict.reasons.join("; ") || "Verification failed",
        evidenceSha256: verdict.evidenceSha256,
      });
      await captureFailureEvidence(evidenceServices, {
        source: "verify_fail",
        sessionId: "gateway",
        agentId: originFor(ws),
        failureClass: classifyFailure({
          status: "VERIFY_FAIL",
          reasons: verdict.reasons,
          reason: verdict.reasons.join("; ") || "Verification failed",
        }),
        summary: verdict.reasons.join("; ") || "Verification failed",
        toolName: "skill_write",
        trajectoryExcerpts: [
          {
            step: 1,
            kind: "gate_result",
            content: `VERIFY_FAIL skill_write: ${verdict.reasons.join("; ")}`,
          },
        ],
      });
      sendResult(ws, id, {
        saved: false,
        code: "VERIFY_FAIL",
        blockedReason: verdict.reasons.join("; ") || "Verification failed",
        verification: {
          status: verdict.status,
          proposalId: proposal.id,
          evidenceSha256: verdict.evidenceSha256,
        },
      });
      return;
    }

    audit.append({
      sessionId: "gateway",
      agentId: originFor(ws),
      toolName: "skill_write",
      hookId: "verify",
      outcome: "allow",
      code: "VERIFY_PASS",
      reason: `Proposal ${proposal.id} passed verification`,
      evidenceSha256: verdict.evidenceSha256,
    });

    const result = await skills.saveSkill({
      agentId: originFor(ws),
      sessionId: "gateway",
      frontmatter,
      body: draft.body,
      regulatoryMode: settings.regulatory.enabled,
      skipPolicy: true,
      verificationTicket: createSelfModifyTicket({
        argsSha256: proposal.argsSha256,
        proposalId: proposal.id,
        evidenceSha256: verdict.evidenceSha256,
      }),
      proposalArgs,
      proposalId: proposal.id,
      raw: content,
    });

    if (result.saved) {
      broadcast("skillsChanged", { ...skills.getDiscoverySnapshot() });
    }
    const skillRelPath =
      typeof result.path === "string" && result.path.length > 0
        ? path.isAbsolute(result.path)
          ? path.relative(workspaceRoot, result.path)
          : result.path
        : path.join("skills", name, "SKILL.md");
    const postCheck =
      result.saved && verifier
        ? await verifier.postCheck({
            path: skillRelPath,
            workspaceRoot,
            sessionId: "gateway",
            agentId: originFor(ws),
            toolName: "skill_write",
            regulatoryMode: settings.regulatory.enabled,
          })
        : undefined;
    sendResult(ws, id, {
      ...result,
      verification: {
        status: "pass",
        proposalId: proposal.id,
        evidenceSha256: verdict.evidenceSha256,
      },
      ...(postCheck ? { postCheck } : {}),
    });
  }

  type Handler = (
    ws: WebSocket,
    id: string | number | null | undefined,
    params: Record<string, unknown>
  ) => Promise<void> | void;

  function isFailureClass(value: unknown): value is FailureClass {
    return (
      value === "bad_input" ||
      value === "timeout" ||
      value === "missing_capability" ||
      value === "permission_denied" ||
      value === "unread_output"
    );
  }

  function isLessonScope(value: unknown): value is LessonScope {
    return value === "skill" || value === "memory" || value === "prompt" || value === "workflow";
  }

  function isLessonStatus(value: unknown): value is LessonStatus {
    return value === "active" || value === "archived" || value === "superseded";
  }

  function parseLessonFilter(params: Record<string, unknown>): LessonListFilter {
    const filter: LessonListFilter = {};
    if (isLessonScope(params.scope)) filter.scope = params.scope;
    if (isFailureClass(params.failureClass)) filter.failureClass = params.failureClass;
    if (isLessonStatus(params.status)) filter.status = params.status;
    if (typeof params.limit === "number" && Number.isFinite(params.limit)) {
      filter.limit = params.limit;
    }
    return filter;
  }

  function parseEvidenceRefs(value: unknown): LessonEvidenceRef[] {
    if (!Array.isArray(value)) return [];
    const refs: LessonEvidenceRef[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.evidenceId !== "string" || typeof row.evidenceSha256 !== "string") {
        continue;
      }
      const ref: LessonEvidenceRef = {
        evidenceId: row.evidenceId.trim(),
        evidenceSha256: row.evidenceSha256.trim(),
      };
      if (typeof row.auditHash === "string" && row.auditHash.trim()) {
        ref.auditHash = row.auditHash.trim();
      }
      refs.push(ref);
    }
    return refs;
  }

  function parseLessonRecordInput(params: Record<string, unknown>): {
    scope: LessonScope;
    failureClass: FailureClass;
    title: string;
    pattern: string;
    guidance: string;
    targetRef?: string;
    evidenceRefs: LessonEvidenceRef[];
  } {
    if (!isLessonScope(params.scope)) {
      throw new LessonStoreError("INVALID_LESSON", "scope must be skill, memory, prompt, or workflow.");
    }
    if (!isFailureClass(params.failureClass)) {
      throw new LessonStoreError("INVALID_LESSON", "failureClass is required.");
    }
    if (typeof params.title !== "string" || typeof params.pattern !== "string" || typeof params.guidance !== "string") {
      throw new LessonStoreError("INVALID_LESSON", "title, pattern, and guidance are required.");
    }
    const input: {
      scope: LessonScope;
      failureClass: FailureClass;
      title: string;
      pattern: string;
      guidance: string;
      targetRef?: string;
      evidenceRefs: LessonEvidenceRef[];
    } = {
      scope: params.scope,
      failureClass: params.failureClass,
      title: params.title,
      pattern: params.pattern,
      guidance: params.guidance,
      evidenceRefs: parseEvidenceRefs(params.evidenceRefs),
    };
    if (typeof params.targetRef === "string" && params.targetRef.trim()) {
      input.targetRef = params.targetRef.trim();
    }
    return input;
  }

  function sendVcsError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown,
    fallback: string
  ): void {
    const message = err instanceof Error ? err.message : fallback;
    const code =
      (err instanceof VcsError && err.code === "INTEGRITY_LOCKDOWN") ||
      message.includes("INTEGRITY_LOCKDOWN")
        ? -32001
        : -32602;
    sendError(ws, id, code, message);
  }

  function sendLessonError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown
  ): void {
    if (err instanceof LessonStoreError) {
      sendError(ws, id, -32602, err.message);
      return;
    }
    sendError(
      ws,
      id,
      -32603,
      err instanceof Error ? err.message : "Lesson operation failed."
    );
  }

  function parseProbeIsolation(value: unknown): ProbeIsolationMode {
    if (value === undefined || value === "sandbox-copy") return "sandbox-copy";
    if (value === "docker") return "docker";
    throw new ProbeRunnerError(
      "INVALID_PROBE_ISOLATION",
      "isolation must be 'docker' or 'sandbox-copy'."
    );
  }

  function parseProbeFixtures(value: unknown): ProbeFixture[] {
    if (!Array.isArray(value) || value.length === 0) {
      throw new ProbeRunnerError(
        "INVALID_PROBE_FIXTURE",
        "fixtures must be a non-empty array."
      );
    }
    return value.map((item, index) => {
      if (!item || typeof item !== "object") {
        throw new ProbeRunnerError("INVALID_PROBE_FIXTURE", "Each fixture must be an object.");
      }
      const row = item as Record<string, unknown>;
      const id =
        typeof row.id === "string" && row.id.trim() ? row.id.trim() : `fx_${index + 1}`;
      const description =
        typeof row.description === "string" && row.description.trim()
          ? row.description.trim()
          : id;
      const command = typeof row.command === "string" ? row.command : undefined;
      if (!command) {
        throw new ProbeRunnerError(
          "INVALID_PROBE_FIXTURE",
          `Fixture '${id}' requires a command.`
        );
      }
      return { id, description, command };
    });
  }

  function parseProbePatches(value: unknown): ProbeCandidatePatch[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      throw new ProbeRunnerError(
        "INVALID_PROBE_PATCH",
        "candidatePatches must be an array."
      );
    }
    return validateCandidatePatches(
      value.map((item) => {
        if (!item || typeof item !== "object") {
          throw new ProbeRunnerError(
            "INVALID_PROBE_PATCH",
            "Each candidate patch must be an object."
          );
        }
        const row = item as Record<string, unknown>;
        return {
          path: typeof row.path === "string" ? row.path : "",
          content: typeof row.content === "string" ? row.content : "",
        };
      })
    );
  }

  function parseProbeBudget(value: unknown): Partial<ProbeBudget> | undefined {
    if (value === undefined) return { profile: "local" };
    if (!value || typeof value !== "object") {
      throw new ProbeRunnerError("INVALID_PROBE_BUDGET", "budget must be an object.");
    }
    const row = value as Record<string, unknown>;
    const budget: Partial<ProbeBudget> = {
      profile: row.profile === "frontier" ? "frontier" : "local",
    };
    if (typeof row.maxRounds === "number") budget.maxRounds = row.maxRounds;
    if (typeof row.maxWallClockMs === "number") budget.maxWallClockMs = row.maxWallClockMs;
    if (row.maxTotalTokens === null || typeof row.maxTotalTokens === "number") {
      budget.maxTotalTokens = row.maxTotalTokens;
    }
    if (typeof row.concurrencySlots === "number") {
      budget.concurrencySlots = row.concurrencySlots;
    }
    return budget;
  }

  function sendProbeError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown
  ): void {
    if (err instanceof ProbeRunnerError) {
      const code = err.message.includes("INTEGRITY_LOCKDOWN") ? -32001 : -32602;
      sendError(ws, id, code, err.message);
      return;
    }
    sendError(
      ws,
      id,
      -32603,
      err instanceof Error ? err.message : "Probe operation failed."
    );
  }

  function parseCandidateEvidenceRefs(value: unknown): CandidateEvidenceRef[] {
    if (!Array.isArray(value)) return [];
    const refs: CandidateEvidenceRef[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.evidenceId !== "string" || typeof row.evidenceSha256 !== "string") {
        continue;
      }
      refs.push({
        evidenceId: row.evidenceId.trim(),
        evidenceSha256: row.evidenceSha256.trim(),
      });
    }
    return refs;
  }

  function parseTightenCheck(value: unknown): TightenVerifyCheckProposal | undefined {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new CandidateError("INVALID_CANDIDATE", "tightenCheck must be an object.");
    }
    const row = value as Record<string, unknown>;
    const proposal: TightenVerifyCheckProposal = {
      checkId: typeof row.checkId === "string" ? row.checkId : "",
      description: typeof row.description === "string" ? row.description : "",
      targetTool: typeof row.targetTool === "string" ? row.targetTool : "",
      assertion: (typeof row.assertion === "string"
        ? row.assertion
        : "") as TightenVerifyCheckProposal["assertion"],
      tightenOnly: true,
    };
    if (typeof row.value === "string" || typeof row.value === "number") {
      proposal.value = row.value;
    }
    if (row.tightenOnly !== true) {
      proposal.tightenOnly = true;
      throw new CandidateError(
        "INVALID_CANDIDATE",
        "tightenCheck.tightenOnly must be true."
      );
    }
    return proposal;
  }

  function parseCandidateProposeInput(params: Record<string, unknown>): CandidateProposeInput {
    const targetKind = typeof params.targetKind === "string" ? params.targetKind : "";
    const input: CandidateProposeInput = {
      targetKind: targetKind as CandidateTargetKind,
      targetPath: typeof params.targetPath === "string" ? params.targetPath : "",
      candidateContent:
        typeof params.candidateContent === "string" ? params.candidateContent : "",
      evidenceRefs: parseCandidateEvidenceRefs(params.evidenceRefs),
    };
    if (Array.isArray(params.lessonIds)) {
      input.lessonIds = params.lessonIds.filter((item): item is string => typeof item === "string");
    }
    const tightenCheck = parseTightenCheck(params.tightenCheck);
    if (tightenCheck) input.tightenCheck = tightenCheck;
    if (typeof params.priorProseFailureCount === "number") {
      input.priorProseFailureCount = params.priorProseFailureCount;
    }
    return input;
  }

  function sendCandidateError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown
  ): void {
    if (err instanceof CandidateError) {
      const code = err.message.includes("INTEGRITY_LOCKDOWN") ? -32001 : -32602;
      sendError(ws, id, code, err.message);
      return;
    }
    sendError(
      ws,
      id,
      -32603,
      err instanceof Error ? err.message : "Candidate operation failed."
    );
  }

  function requirePromotionManager(): PromotionManager {
    if (!promotionManager) {
      throw new PromotionError(
        "PROMOTION_INELIGIBLE",
        "Promotion requires the Phase 1.2 Verifier self-modify gate."
      );
    }
    return promotionManager;
  }

  function assertOperatorMutation(ws: WebSocket, method: string): void {
    if (originFor(ws) !== "operator") {
      throw new PromotionError("OPERATOR_ONLY", `${method} is operator-only.`);
    }
  }

  function parseJudgeVerdict(value: unknown): JudgeVerdict | undefined {
    if (value === undefined) return undefined;
    if (value === "accept" || value === "reject") return value;
    throw new PromotionError("INVALID_PROMOTION", "judgeVerdict must be 'accept' or 'reject'.");
  }

  function sendPromotionError(
    ws: WebSocket,
    id: string | number | null | undefined,
    err: unknown
  ): void {
    if (err instanceof PromotionError) {
      const code =
        err.message.includes("INTEGRITY_LOCKDOWN") || err.code === "INTEGRITY_LOCKDOWN"
          ? -32001
          : -32602;
      sendError(ws, id, code, err.message);
      return;
    }
    sendError(
      ws,
      id,
      -32603,
      err instanceof Error ? err.message : "Promotion operation failed."
    );
  }

  async function reloadSkillsIfNeeded(targetPath: string): Promise<void> {
    if (targetPath.split(/[\\/]/)[0] === "skills") {
      await skills.reloadIndex();
      broadcast("skillsChanged", { ...skills.getDiscoverySnapshot() });
    }
  }

  function auditCandidate(
    ws: WebSocket,
    toolName: string,
    code: string,
    candidate: CandidateChange | { candidateId?: string; targetPath?: string; status?: string },
    outcome: "allow" | "block" = "allow"
  ): void {
    audit.append({
      sessionId: "gateway",
      agentId: originFor(ws),
      toolName,
      hookId: "improve",
      outcome,
      code,
      reason: JSON.stringify({
        candidateId: candidate.candidateId ?? null,
        targetPath: candidate.targetPath ?? null,
        status: candidate.status ?? null,
      }),
    });
  }

  function defaultCandidateFixtures(candidate: CandidateChange): ProbeFixture[] {
    const quoted = candidate.targetPath.replaceAll("'", "");
    return [
      {
        id: "candidate-target-present",
        description: "candidate target remains readable in the isolated copy",
        command: `test -f '${quoted}' || test ! -e '${quoted}'`,
      },
    ];
  }

  function auditProbe(
    ws: WebSocket,
    toolName: string,
    code: string,
    run: ProbeRun,
    outcome: "allow" | "block" = "allow"
  ): void {
    audit.append({
      sessionId: "gateway",
      agentId: originFor(ws),
      toolName,
      hookId: "improve",
      outcome,
      code,
      reason: JSON.stringify({
        probeId: run.probeId,
        status: run.status,
        isolation: run.isolation,
        regressions: run.regressions,
        candidateDiffSha256: run.candidateDiffSha256,
      }),
    });
  }

  const handlers: Record<string, Handler> = {
    "system.status"(ws, id) {
      sendResult(ws, id, {
        name: "Vanta Prime Gateway",
        version: GATEWAY_VERSION,
        workspaceRoot,
        posture:
          enabledCapabilityCount(settings) === 0 ? "default-off" : "custom",
        enabledCapabilities: enabledCapabilityCount(settings),
        regulatoryMode: settings.regulatory.enabled,
        validatedSources: settings.regulatory.validatedSources.length,
        integrityLockdown: lockdown,
        guard: publicGuardSummary(guardConfigState),
      });
    },

    "system.version"(ws, id) {
      sendResult(ws, id, gatewayApiVersionInfo());
    },

    "gateway.apiVersion"(ws, id) {
      sendResult(ws, id, gatewayApiVersionInfo());
    },

    ping(_ws, id) {
      sendResult(_ws, id, { pong: true, timestamp: new Date().toISOString() });
    },

    health(ws, id) {
      sendResult(ws, id, {
        ok: !lockdown.active,
        status: lockdown.active ? "integrity_lockdown" : "ok",
        lockdown,
        timestamp: new Date().toISOString(),
      });
    },

    "settings.get"(ws, id) {
      sendResult(ws, id, settings);
    },

    "policy.capabilities"(ws, id) {
      sendResult(
        ws,
        id,
        CAPABILITY_KEYS.map((key) => ({
          key,
          ...CAPABILITY_META[key],
        }))
      );
    },

    "policy.posturePresets"(ws, id) {
      sendResult(ws, id, { presets: listPosturePresets() });
    },

    "settings.setCapability"(ws, id, params) {
      const key = params.key;
      if (!isCapabilityKey(key)) {
        sendError(ws, id, -32602, "Invalid capability key.");
        return;
      }
      const patch: { enabled?: boolean; approval?: ApprovalMode } = {};
      if (typeof params.enabled === "boolean") patch.enabled = params.enabled;
      if (params.approval !== undefined) {
        if (!isApprovalMode(params.approval)) {
          sendError(ws, id, -32602, "approval must be 'ask' or 'allow'.");
          return;
        }
        if (key === "vcs.remotePush" && params.approval === "allow") {
          sendError(
            ws,
            id,
            -32602,
            "vcs.remotePush always requires explicit human approval."
          );
          return;
        }
        patch.approval = params.approval;
      }
      if (Object.keys(patch).length === 0) {
        sendError(ws, id, -32602, "Provide enabled and/or approval.");
        return;
      }

      const next = applySettingsPatch(
        settings,
        { capabilities: { [key]: patch } },
        workspaceRoot
      );
      try {
        persistSettings(next, "settings.setCapability");
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32603,
          err instanceof Error ? err.message : "Failed to persist audited settings."
        );
        return;
      }
      broadcast("settingsChanged", { settings });
      sendResult(ws, id, {
        key,
        state: settings.capabilities[key],
        effectiveMode: effectiveMode(settings, key),
        meta: CAPABILITY_META[key],
        settings,
      });
    },

    "settings.update"(ws, id, params) {
      const patch: Record<string, unknown> = {};
      if ("capabilities" in params) patch.capabilities = params.capabilities;
      if ("regulatory" in params) patch.regulatory = params.regulatory;
      if ("network" in params) patch.network = params.network;
      if ("blockedPathPatterns" in params) {
        patch.blockedPathPatterns = params.blockedPathPatterns;
      }
      if ("providers" in params) patch.providers = params.providers;
      if ("skills" in params) patch.skills = params.skills;
      if (Object.keys(patch).length === 0) {
        sendError(ws, id, -32602, "No updatable settings field provided.");
        return;
      }
      let next: VantaSecuritySettings;
      try {
        next = applySettingsPatch(
          settings,
          patch as Parameters<typeof applySettingsPatch>[1],
          workspaceRoot
        );
      } catch (err: unknown) {
        const message =
          err instanceof SettingsValidationError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : "Invalid settings patch.";
        sendError(ws, id, -32602, message);
        return;
      }
      const before = settings;
      try {
        persistSettings(next, "settings.update");
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32603,
          err instanceof Error ? err.message : "Failed to persist audited settings."
        );
        return;
      }
      if (providersChanged(before, settings)) {
        try {
          audit.append({
            sessionId: "gateway",
            agentId: "operator",
            toolName: "settings.update",
            hookId: "settings",
            outcome: "allow",
            code: SETTINGS_UPDATED_CODE,
            reason: `providers updated activeId=${settings.providers.activeId}`,
          });
        } catch (err: unknown) {
          sendError(
            ws,
            id,
            -32603,
            err instanceof Error ? err.message : "Failed to audit provider settings."
          );
          return;
        }
        reloadActiveProvider(settings);
      }
      broadcast("settingsChanged", { settings });
      if (!before.regulatory.enabled && settings.regulatory.enabled) {
        void persistentDriver?.pauseAll("regulatory_mode_enabled");
      }
      sendResult(ws, id, settings);
    },

    "providers.list"(ws, id) {
      sendResult(
        ws,
        id,
        listProviders(settings, { homeDir, env: process.env })
      );
    },

    "providers.roles"(ws, id) {
      sendResult(ws, id, {
        ...listProviderRoles(settings),
        registry: providerRegistry.roles(),
      });
    },

    async "providers.health"(ws, id, params) {
      const providerId =
        typeof params.providerId === "string"
          ? params.providerId
          : typeof params.id === "string"
            ? params.id
            : undefined;
      try {
        const results = await providerRegistry.health(providerId);
        sendResult(ws, id, { results });
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32603,
          err instanceof Error ? err.message : "Provider health check failed."
        );
      }
    },

    async "providers.test"(ws, id, params) {
      const providerId =
        typeof params.providerId === "string" ? params.providerId : undefined;
      const candidate =
        typeof params.baseUrl === "string" ||
        typeof params.model === "string" ||
        typeof params.apiKeyRef === "string" ||
        typeof params.kind === "string"
          ? {
              baseUrl: typeof params.baseUrl === "string" ? params.baseUrl : undefined,
              model: typeof params.model === "string" ? params.model : undefined,
              apiKeyRef:
                typeof params.apiKeyRef === "string" ? params.apiKeyRef : undefined,
              kind:
                typeof params.kind === "string"
                  ? (params.kind as ProviderKind)
                  : undefined,
            }
          : undefined;
      if (typeof params.apiKey === "string") {
        sendError(
          ws,
          id,
          -32602,
          "SECRET_REF_REQUIRED: plaintext API keys are not accepted. Use apiKeyRef."
        );
        return;
      }
      try {
        const result = await runProviderTest({
          settings,
          providerId,
          candidate,
          homeDir,
          fetch: options.llmFetch,
        });
        sendResult(ws, id, result);
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Provider test failed.";
        sendError(ws, id, -32603, message);
      }
    },

    async "policy.testToolCall"(ws, id, params) {
      const toolName = typeof params.toolName === "string" ? params.toolName : "";
      if (!toolName) {
        sendError(ws, id, -32602, "toolName is required.");
        return;
      }
      const requiredCapability = params.requiredCapability;
      if (requiredCapability !== undefined && !isCapabilityKey(requiredCapability)) {
        sendError(ws, id, -32602, "Unknown requiredCapability.");
        return;
      }
      const backend =
        typeof params.backend === "string" && VALID_BACKENDS.has(params.backend)
          ? (params.backend as "local" | "docker" | "ssh")
          : "local";

      const args =
        params.args && typeof params.args === "object" && !Array.isArray(params.args)
          ? (params.args as Record<string, unknown>)
          : {};

      const verdict = await policy.evaluate({
        agentId: originFor(ws),
        sessionId:
          typeof params.sessionId === "string" ? params.sessionId : "default",
        toolName,
        requiredCapability,
        args,
        backend,
        regulatoryMode:
          typeof params.regulatoryMode === "boolean"
            ? params.regulatoryMode
            : settings.regulatory.enabled,
      });
      sendResult(ws, id, verdict);
    },

    "regulatory.verify"(ws, id, params) {
      const draft = typeof params.draft === "string" ? params.draft : "";
      const registrySources = registryValidatedSources();
      const sources =
        registrySources.length > 0
          ? registrySources
          : settings.regulatory.validatedSources;
      const result = verifyRegulatoryOutput(
        draft,
        sources,
        settings.regulatory.failClosedOnNoSources && sources.length === 0
      );
      sendResult(ws, id, result);
    },

    "audit.tail"(ws, id, params) {
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : 50;
      sendResult(ws, id, { events: audit.tail(limit) });
    },

    "audit.query"(ws, id, params) {
      try {
        sendResult(ws, id, audit.query(parseAuditQuery(params)));
      } catch (err: unknown) {
        if (!(err instanceof AuditQueryError)) throw err;
        sendError(ws, id, -32602, err.message);
      }
    },

    "audit.migrateAnchor"(ws, id, params) {
      sendResult(ws, id, audit.migrateAnchor(params.expectedCount));
    },
    "audit.verify"(ws, id) {
      sendResult(ws, id, audit.verifyChain());
    },

    "verify.classifyFailure"(ws, id, params) {
      const failureClass = classifyFailure(params);
      sendResult(ws, id, {
        failureClass,
        fallback: fallbackDirective(failureClass),
      });
    },

    "evidence.list"(ws, id, params) {
      const filter: {
        failureClass?: ReturnType<typeof classifyFailure>;
        source?:
          | "verify_fail"
          | "post_check_fail"
          | "tool_error"
          | "persistent_run"
          | "gate_fail"
          | "subagent_fail";
        sessionId?: string;
        runId?: string;
        limit?: number;
      } = {};
      if (typeof params.failureClass === "string") {
        filter.failureClass = classifyFailure({ reason: params.failureClass });
        if (
          params.failureClass === "bad_input" ||
          params.failureClass === "timeout" ||
          params.failureClass === "missing_capability" ||
          params.failureClass === "permission_denied" ||
          params.failureClass === "unread_output"
        ) {
          filter.failureClass = params.failureClass;
        }
      }
      if (
        params.source === "verify_fail" ||
        params.source === "post_check_fail" ||
        params.source === "tool_error" ||
        params.source === "persistent_run" ||
        params.source === "gate_fail" ||
        params.source === "subagent_fail"
      ) {
        filter.source = params.source;
      }
      if (typeof params.sessionId === "string" && params.sessionId.trim()) {
        filter.sessionId = params.sessionId.trim();
      }
      if (typeof params.runId === "string" && params.runId.trim()) {
        filter.runId = params.runId.trim();
      }
      if (typeof params.limit === "number" && Number.isFinite(params.limit)) {
        filter.limit = params.limit;
      }
      sendResult(ws, id, { evidence: evidenceStore.list(filter) });
    },

    "evidence.get"(ws, id, params) {
      const evidenceId =
        typeof params.evidenceId === "string" ? params.evidenceId.trim() : "";
      if (!evidenceId) {
        sendError(ws, id, -32602, "evidenceId is required.");
        return;
      }
      const row = evidenceStore.get(evidenceId);
      if (!row) {
        sendError(ws, id, -32602, `Unknown evidence '${evidenceId}'.`);
        return;
      }
      sendResult(ws, id, row);
    },

    "evidence.verify"(ws, id, params) {
      const evidenceId =
        typeof params.evidenceId === "string" ? params.evidenceId.trim() : undefined;
      sendResult(ws, id, evidenceStore.verify(evidenceId || undefined));
    },

    "artifacts.list"(ws, id) {
      sendResult(ws, id, { artifacts: artifactStore.list() });
    },

    "artifacts.get"(ws, id, params) {
      const artifactId =
        typeof params.artifactId === "string" ? params.artifactId.trim() : "";
      if (!artifactId) {
        sendError(ws, id, -32602, "artifactId is required.");
        return;
      }
      const artifact = artifactStore.get(artifactId);
      if (!artifact) {
        sendError(ws, id, -32602, `Unknown artifact '${artifactId}'.`);
        return;
      }
      sendResult(ws, id, {
        artifactId: artifact.artifactId,
        kind: artifact.kind,
        mimeType: artifact.mimeType,
        byteLength: artifact.byteLength,
        artifactSha256: artifact.artifactSha256,
        sidecarSha256: artifact.sidecarSha256,
        provenance: artifact.provenance,
      });
    },

    "artifacts.verify"(ws, id, params) {
      const artifactId =
        typeof params.artifactId === "string" ? params.artifactId.trim() : "";
      if (artifactId) {
        sendResult(ws, id, artifactStore.verifyArtifact(artifactId));
        return;
      }
      const results = artifactStore.list().map((item) =>
        artifactStore.verifyArtifact(item.artifactId)
      );
      sendResult(ws, id, {
        ok: results.every((item) => item.ok),
        results,
      });
    },

    async "media.generate"(ws, id, params) {
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      const kind: ArtifactKind =
        params.kind === "audio" || params.kind === "video" || params.kind === "image"
          ? params.kind
          : "image";
      try {
        const generated = await mediaGenerate.generate({
          prompt,
          kind,
          mimeType: typeof params.mimeType === "string" ? params.mimeType : undefined,
          model: typeof params.model === "string" ? params.model : undefined,
          sessionId: "gateway",
          agentId: "operator",
        });
        sendResult(ws, id, {
          ok: true,
          artifactId: generated.artifact.artifactId,
          artifactSha256: generated.artifact.artifactSha256,
          sidecarSha256: generated.artifact.sidecarSha256,
          mimeType: generated.artifact.mimeType,
          kind: generated.artifact.kind,
          providerId: generated.providerId,
          model: generated.model,
        });
      } catch (err: unknown) {
        const message =
          err instanceof MediaGenerateError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : "media.generate failed.";
        sendError(ws, id, -32000, message);
      }
    },

    "agents.list"(ws, id) {
      sendResult(ws, id, { agents: agentStore.list() });
    },

    "agents.get"(ws, id, params) {
      const agentId = typeof params.id === "string" ? params.id.trim() : "";
      if (!agentId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        sendResult(ws, id, agentStore.require(agentId));
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.get failed.");
      }
    },

    "agents.create"(ws, id, params) {
      try {
        sendResult(ws, id, agentStore.create(params));
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.create failed.");
      }
    },

    "agents.update"(ws, id, params) {
      const agentId = typeof params.id === "string" ? params.id.trim() : "";
      if (!agentId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const patch = { ...params };
      delete patch.id;
      try {
        sendResult(ws, id, agentStore.update(agentId, patch));
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.update failed.");
      }
    },

    "agents.delete"(ws, id, params) {
      const agentId = typeof params.id === "string" ? params.id.trim() : "";
      if (!agentId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        agentStore.delete(agentId);
        sendResult(ws, id, { ok: true, id: agentId });
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.delete failed.");
      }
    },

    "agents.routes.list"(ws, id) {
      sendResult(ws, id, { rules: agentRouter.listRules() });
    },

    "agents.routes.set"(ws, id, params) {
      try {
        const rules = agentRouter.setRules(params.rules);
        sendResult(ws, id, { rules });
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.routes.set failed.");
      }
    },

    "agents.routes.resolve"(ws, id, params) {
      try {
        sendResult(ws, id, agentRouter.resolve(params));
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.routes.resolve failed.");
      }
    },

    "agents.send"(ws, id, params) {
      try {
        const authenticatedAgentId = authenticatedAgentIdFor(ws, params);
        if (!authenticatedAgentId) {
          sendError(
            ws,
            id,
            -32602,
            connectionAgentIds.has(ws)
              ? "Agent-scoped connections cannot override the bound agentId."
              : "Authenticated agentId is required."
          );
          return;
        }
        const sent = agentBus.sendAs(authenticatedAgentId, params);
        sendResult(ws, id, sent);
        void consumeRelayedMessage(sent).catch(() => undefined);
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.send failed.");
      }
    },

    "agents.messages.list"(ws, id, params) {
      try {
        const status =
          typeof params.status === "string"
            ? (params.status as AgentMessageStatus)
            : undefined;
        sendResult(ws, id, {
          messages: agentBus.list({
            agentId:
              typeof params.agentId === "string" ? params.agentId.trim() : undefined,
            status,
            correlationId:
              typeof params.correlationId === "string"
                ? params.correlationId.trim()
                : undefined,
          }),
        });
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.messages.list failed.");
      }
    },

    "agents.messages.get"(ws, id, params) {
      const messageId = typeof params.id === "string" ? params.id.trim() : "";
      if (!messageId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        sendResult(ws, id, agentBus.get(messageId));
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.messages.get failed.");
      }
    },

    "agents.messages.ack"(ws, id, params) {
      const messageId = typeof params.id === "string" ? params.id.trim() : "";
      if (!messageId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        const ackAgentId = authenticatedAgentIdFor(ws, params);
        if (!ackAgentId) {
          sendError(
            ws,
            id,
            -32602,
            connectionAgentIds.has(ws)
              ? "Agent-scoped connections cannot override the bound agentId."
              : "Authenticated agentId is required."
          );
          return;
        }
        sendResult(ws, id, agentBus.ack(messageId, { agentId: ackAgentId }));
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.messages.ack failed.");
      }
    },

    "agents.capability.evaluate"(ws, id, params) {
      const agentId = typeof params.agentId === "string" ? params.agentId.trim() : "";
      const capability = params.capability;
      if (!agentId) {
        sendError(ws, id, -32602, "agentId is required.");
        return;
      }
      if (!isCapabilityKey(capability)) {
        sendError(ws, id, -32602, "capability is required.");
        return;
      }
      try {
        const profile = agentStore.require(agentId);
        const args =
          params.args && typeof params.args === "object" && !Array.isArray(params.args)
            ? (params.args as Record<string, unknown>)
            : {};
        const verdict = evaluateAgentCapability(settings, profile, capability, args, {
          audit,
          sessionId: "gateway",
          origin: typeof params.origin === "string" ? params.origin : undefined,
        });
        sendResult(ws, id, verdict);
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.capability.evaluate failed.");
      }
    },

    "agents.workspace.assert"(ws, id, params) {
      const agentId = typeof params.agentId === "string" ? params.agentId.trim() : "";
      const targetPath = typeof params.path === "string" ? params.path : "";
      if (!agentId || !targetPath) {
        sendError(ws, id, -32602, "agentId and path are required.");
        return;
      }
      try {
        const profile = agentStore.require(agentId);
        const peerWorkspaceRoots = agentStore
          .list()
          .filter((item) => item.id !== agentId)
          .map((item) => item.workspaceRoot);
        const resolved = assertAgentWorkspacePath(profile, targetPath, {
          audit,
          sessionId: "gateway",
          peerWorkspaceRoots,
        });
        sendResult(ws, id, { ok: true, path: resolved });
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.workspace.assert failed.");
      }
    },

    "agents.skill.assert"(ws, id, params) {
      const agentId = typeof params.agentId === "string" ? params.agentId.trim() : "";
      const skillId =
        typeof params.skillId === "string"
          ? params.skillId.trim()
          : typeof params.name === "string"
            ? params.name.trim()
            : "";
      if (!agentId || !skillId) {
        sendError(ws, id, -32602, "agentId and skillId are required.");
        return;
      }
      try {
        const profile = agentStore.require(agentId);
        sendResult(ws, id, {
          ok: true,
          skillId: assertAgentSkill(profile, skillId, {
            audit,
            sessionId: "gateway",
          }),
        });
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.skill.assert failed.");
      }
    },

    "agents.relay.evaluate"(ws, id, params) {
      const agentId = typeof params.agentId === "string" ? params.agentId.trim() : "";
      const origin = typeof params.origin === "string" ? params.origin.trim() : "";
      const capability = params.capability;
      if (!agentId || !origin) {
        sendError(ws, id, -32602, "agentId and origin are required.");
        return;
      }
      if (!isCapabilityKey(capability)) {
        sendError(ws, id, -32602, "capability is required.");
        return;
      }
      try {
        const profile = agentStore.require(agentId);
        const args =
          params.args && typeof params.args === "object" && !Array.isArray(params.args)
            ? (params.args as Record<string, unknown>)
            : {};
        const verdict = evaluateAgentRelayedCapability(
          settings,
          profile,
          origin,
          capability,
          args,
          { audit, sessionId: "gateway" }
        );
        sendResult(ws, id, verdict);
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agents.relay.evaluate failed.");
      }
    },

    "channels.list"(ws, id) {
      sendResult(ws, id, { channels: channelRuntime.manager?.list() ?? [] });
    },

    "channels.get"(ws, id, params) {
      const channelId =
        typeof params.channelId === "string" ? params.channelId.trim() : "";
      if (!channelId) {
        sendError(ws, id, -32602, "channelId is required.");
        return;
      }
      const channel = channelRuntime.manager?.get(channelId);
      if (!channel) {
        sendError(ws, id, -32602, `Unknown channel '${channelId}'.`);
        return;
      }
      sendResult(ws, id, channel);
    },

    async "channels.send"(ws, id, params) {
      const channelId =
        typeof params.channelId === "string" ? params.channelId.trim() : "";
      const recipient =
        typeof params.recipient === "string" ? params.recipient.trim() : "";
      const text = typeof params.text === "string" ? params.text : "";
      if (!channelId || !recipient) {
        sendError(ws, id, -32602, "channelId and recipient are required.");
        return;
      }
      try {
        const receipt = await channelRuntime.manager!.send({
          channelId,
          recipient,
          text,
          sessionId: "gateway",
          agentId: originFor(ws),
          citationCount:
            typeof params.citationCount === "number" ? params.citationCount : undefined,
          artifactSha256s: Array.isArray(params.artifactSha256s)
            ? params.artifactSha256s.filter((item): item is string => typeof item === "string")
            : undefined,
        });
        sendResult(ws, id, receipt);
      } catch (err: unknown) {
        const message =
          err instanceof ChannelError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : "channels.send failed.";
        sendError(ws, id, -32000, message);
      }
    },

    async "channels.ingestInbound"(ws, id, params) {
      const channelId =
        typeof params.channelId === "string" ? params.channelId.trim() : "";
      if (!channelId) {
        sendError(ws, id, -32602, "channelId is required.");
        return;
      }
      const rawBody =
        typeof params.rawBody === "string"
          ? params.rawBody
          : JSON.stringify({
              text: typeof params.text === "string" ? params.text : "",
              recipient:
                typeof params.recipient === "string" ? params.recipient : undefined,
            });
      try {
        const probe =
          params.probe && typeof params.probe === "object" && !Array.isArray(params.probe)
            ? (params.probe as {
                toolName?: string;
                requiredCapability?: string;
                args?: Record<string, unknown>;
              })
            : undefined;
        const result = await channelRuntime.manager!.ingestInbound({
          channelId,
          rawBody,
          headers:
            params.headers && typeof params.headers === "object"
              ? (params.headers as Record<string, string>)
              : undefined,
          skipSignature: params.skipSignature !== false,
          probe:
            probe && typeof probe.toolName === "string"
              ? {
                  toolName: probe.toolName,
                  requiredCapability: probe.requiredCapability as
                    | CapabilityKey
                    | undefined,
                  args: probe.args,
                }
              : undefined,
        });
        sendResult(ws, id, result);
        const inboundText =
          typeof (result as { text?: unknown }).text === "string"
            ? ((result as { text: string }).text)
            : typeof params.text === "string"
              ? params.text
              : "";
        if (inboundText.trim()) {
          try {
            const routed = agentRouter.resolve({
              origin: `channel:${channelId}`,
              channelId,
              text: inboundText,
            });
            void runtime
              .runTurn({
                sessionId: `channel_${channelId}`,
                agentContext: contextForProfile({
                  store: agentStore,
                  profile: routed.profile,
                  backendWorkspaceRoot: workspaceRoot,
                }),
                userPrompt: inboundText,
                settings,
                origin: `channel:${channelId}`,
                approvalSource: "channels.ingestInbound",
              })
              .catch(() => undefined);
          } catch {
            // No matching route: inbound ingest stays advisory unless a route exists.
          }
        }
      } catch (err: unknown) {
        const message =
          err instanceof ChannelError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : "channels.ingestInbound failed.";
        sendError(ws, id, -32000, message);
      }
    },

    "channels.receipts"(ws, id, params) {
      const channelId =
        typeof params.channelId === "string" ? params.channelId.trim() : undefined;
      sendResult(ws, id, {
        receipts: channelRuntime.manager?.listReceipts(channelId || undefined) ?? [],
      });
    },

    "improve.lessons.list"(ws, id, params) {
      const filter = parseLessonFilter(params);
      const lessons = lessonsStore.list(filter);
      sendResult(ws, id, {
        lessons,
        advisory: lessonsStore.formatSuggestionsAsUntrustedData(lessons),
        suggestOnly: true,
      });
    },

    "improve.lessons.get"(ws, id, params) {
      const lessonId = typeof params.lessonId === "string" ? params.lessonId.trim() : "";
      if (!lessonId) {
        sendError(ws, id, -32602, "lessonId is required.");
        return;
      }
      const lesson = lessonsStore.get(lessonId);
      if (!lesson) {
        sendError(ws, id, -32602, `Unknown lesson '${lessonId}'.`);
        return;
      }
      sendResult(ws, id, {
        lesson,
        advisory: lessonsStore.formatSuggestionsAsUntrustedData([lesson]),
        suggestOnly: true,
      });
    },

    "improve.lessons.search"(ws, id, params) {
      const query = typeof params.query === "string" ? params.query : "";
      if (!query.trim()) {
        sendError(ws, id, -32602, "query is required.");
        return;
      }
      const lessons = lessonsStore.search(query, parseLessonFilter(params));
      sendResult(ws, id, {
        lessons,
        advisory: lessonsStore.formatSuggestionsAsUntrustedData(lessons),
        suggestOnly: true,
      });
    },

    async "improve.lessons.record"(ws, id, params) {
      try {
        const input = parseLessonRecordInput(params);
        const proposalArgs = {
          scope: input.scope,
          failureClass: input.failureClass,
          title: input.title,
          pattern: input.pattern,
          guidance: input.guidance,
          targetRef: input.targetRef ?? null,
          evidenceRefs: input.evidenceRefs,
        };
        const ticket = createSelfModifyTicket({
          argsSha256: hashSelfModifyArgs(proposalArgs),
          proposalId: `lsnprop_${crypto.randomBytes(8).toString("hex")}`,
        });
        const lesson = await lessonsStore.record(input, {
          sessionId: "gateway",
          agentId: originFor(ws),
          toolName: "improve.lessons.record",
          ticket,
          proposalArgs,
          proposalId: ticket.proposalId,
        });
        audit.append({
          sessionId: "gateway",
          agentId: originFor(ws),
          toolName: "improve.lessons.record",
          hookId: "improve",
          outcome: "allow",
          code: "LESSON_RECORDED",
          reason: JSON.stringify({
            lessonId: lesson.lessonId,
            contentSha256: lesson.contentSha256,
            evidenceSha256s: lesson.evidenceRefs.map((ref) => ref.evidenceSha256),
            snapshotId: lesson.snapshotId ?? null,
          }),
          evidenceSha256: lesson.evidenceRefs[0]?.evidenceSha256,
        });
        sendResult(ws, id, {
          lesson,
          advisory: lessonsStore.formatSuggestionsAsUntrustedData([lesson]),
          suggestOnly: true,
        });
      } catch (err: unknown) {
        sendLessonError(ws, id, err);
      }
    },

    async "improve.lessons.archive"(ws, id, params) {
      const lessonId = typeof params.lessonId === "string" ? params.lessonId.trim() : "";
      const reason =
        typeof params.reason === "string" && params.reason.trim()
          ? params.reason.trim()
          : "archived by operator";
      if (!lessonId) {
        sendError(ws, id, -32602, "lessonId is required.");
        return;
      }
      try {
        const proposalArgs = { lessonId, reason };
        const ticket = createSelfModifyTicket({
          argsSha256: hashSelfModifyArgs(proposalArgs),
          proposalId: `lsnprop_${crypto.randomBytes(8).toString("hex")}`,
        });
        const lesson = await lessonsStore.archive(lessonId, reason, {
          sessionId: "gateway",
          agentId: originFor(ws),
          toolName: "improve.lessons.archive",
          ticket,
          proposalArgs,
          proposalId: ticket.proposalId,
        });
        audit.append({
          sessionId: "gateway",
          agentId: originFor(ws),
          toolName: "improve.lessons.archive",
          hookId: "improve",
          outcome: "allow",
          code: "LESSON_ARCHIVED",
          reason: JSON.stringify({
            lessonId: lesson.lessonId,
            contentSha256: lesson.contentSha256,
            snapshotId: lesson.snapshotId ?? null,
          }),
        });
        sendResult(ws, id, { lesson, suggestOnly: true });
      } catch (err: unknown) {
        sendLessonError(ws, id, err);
      }
    },

    async "improve.probe.run"(ws, id, params) {
      try {
        if (lockdown.active) {
          throw new ProbeRunnerError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: probe start refused."
          );
        }
        const fixtures = parseProbeFixtures(params.fixtures);
        const candidatePatches = parseProbePatches(params.candidatePatches);
        const isolation = parseProbeIsolation(params.isolation);
        const budget = parseProbeBudget(params.budget);
        const evidenceRefs = Array.isArray(params.evidenceRefs)
          ? params.evidenceRefs.filter((item): item is string => typeof item === "string")
          : [];
        const started = await probeRunner!.run({
          fixtures,
          candidatePatches,
          isolation,
          budget,
          evidenceRefs,
        });
        const terminalCode =
          started.status === "killed"
            ? "IMPROVE_PROBE_KILLED"
            : started.status === "passed"
              ? "IMPROVE_PROBE_COMPLETED"
              : "IMPROVE_PROBE_FAILED";
        auditProbe(
          ws,
          "improve.probe.run",
          terminalCode,
          started,
          started.status === "passed" ? "allow" : "block"
        );
        sendResult(ws, id, { probe: started });
      } catch (err: unknown) {
        sendProbeError(ws, id, err);
      }
    },

    "improve.probe.list"(ws, id) {
      sendResult(ws, id, { probes: probeRunner?.list() ?? [] });
    },

    "improve.probe.status"(ws, id, params) {
      const probeId = typeof params.probeId === "string" ? params.probeId.trim() : "";
      if (!probeId) {
        sendError(ws, id, -32602, "probeId is required.");
        return;
      }
      const probe = probeRunner?.status(probeId) ?? null;
      if (!probe) {
        sendError(ws, id, -32602, `Unknown probe '${probeId}'.`);
        return;
      }
      sendResult(ws, id, { probe });
    },

    async "improve.probe.kill"(ws, id, params) {
      const probeId = typeof params.probeId === "string" ? params.probeId.trim() : "";
      const reason =
        typeof params.reason === "string" && params.reason.trim()
          ? params.reason.trim()
          : "operator kill switch";
      if (!probeId) {
        sendError(ws, id, -32602, "probeId is required.");
        return;
      }
      try {
        const probe = await probeRunner!.kill(probeId, reason);
        auditProbe(ws, "improve.probe.kill", "IMPROVE_PROBE_KILLED", probe);
        sendResult(ws, id, { killed: true, probe });
      } catch (err: unknown) {
        sendProbeError(ws, id, err);
      }
    },

    async "improve.probe.killAll"(ws, id, params) {
      const reason =
        typeof params.reason === "string" && params.reason.trim()
          ? params.reason.trim()
          : "operator kill switch";
      try {
        const result = await probeRunner!.killAll(reason);
        for (const probeId of result.killed) {
          const probe = probeRunner!.status(probeId);
          if (probe) auditProbe(ws, "improve.probe.killAll", "IMPROVE_PROBE_KILLED", probe);
        }
        sendResult(ws, id, result);
      } catch (err: unknown) {
        sendProbeError(ws, id, err);
      }
    },

    async "improve.candidates.propose"(ws, id, params) {
      try {
        if (lockdown.active) {
          throw new CandidateError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: candidate propose refused."
          );
        }
        const input = parseCandidateProposeInput(params);
        const candidate = await candidateManager.propose(input);
        broadcast("improve.candidate.updated", { candidate });
        if (candidate.status === "validated") {
          auditCandidate(ws, "improve.candidates.propose", "IMPROVE_CANDIDATE_PROPOSED", candidate);
        } else {
          auditCandidate(
            ws,
            "improve.candidates.propose",
            "IMPROVE_CANDIDATE_VALIDATION_FAILED",
            candidate,
            "block"
          );
        }
        sendResult(ws, id, { candidate });
      } catch (err: unknown) {
        if (err instanceof CandidateError) {
          auditCandidate(
            ws,
            "improve.candidates.propose",
            "IMPROVE_CANDIDATE_REJECTED",
            {
              targetPath: typeof params.targetPath === "string" ? params.targetPath : undefined,
              status: "rejected",
            },
            "block"
          );
        }
        sendCandidateError(ws, id, err);
      }
    },

    async "improve.candidates.retry"(ws, id, params) {
      const candidateId =
        typeof params.candidateId === "string" ? params.candidateId.trim() : "";
      const revisedContent =
        typeof params.candidateContent === "string"
          ? params.candidateContent
          : typeof params.revisedContent === "string"
            ? params.revisedContent
            : "";
      if (!candidateId) {
        sendError(ws, id, -32602, "candidateId is required.");
        return;
      }
      try {
        if (lockdown.active) {
          throw new CandidateError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: candidate retry refused."
          );
        }
        const candidate = await candidateManager.retryValidation(candidateId, revisedContent);
        broadcast("improve.candidate.updated", { candidate });
        if (candidate.status === "fallback") {
          auditCandidate(ws, "improve.candidates.retry", "IMPROVE_CANDIDATE_FALLBACK", candidate, "block");
        } else if (candidate.status === "validated") {
          auditCandidate(ws, "improve.candidates.retry", "IMPROVE_CANDIDATE_PROPOSED", candidate);
        } else {
          auditCandidate(
            ws,
            "improve.candidates.retry",
            "IMPROVE_CANDIDATE_VALIDATION_FAILED",
            candidate,
            "block"
          );
        }
        sendResult(ws, id, { candidate });
      } catch (err: unknown) {
        sendCandidateError(ws, id, err);
      }
    },

    async "improve.candidates.probe"(ws, id, params) {
      const candidateId =
        typeof params.candidateId === "string" ? params.candidateId.trim() : "";
      if (!candidateId) {
        sendError(ws, id, -32602, "candidateId is required.");
        return;
      }
      try {
        if (lockdown.active) {
          throw new CandidateError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: candidate probe refused."
          );
        }
        const current = candidateManager.get(candidateId);
        if (!current) {
          throw new CandidateError("CANDIDATE_NOT_FOUND", `Unknown candidate '${candidateId}'.`);
        }
        if (current.status !== "validated") {
          throw new CandidateError(
            "INVALID_CANDIDATE",
            `Candidate '${candidateId}' must be validated before probing.`
          );
        }
        const fixtures =
          params.fixtures === undefined
            ? defaultCandidateFixtures(current)
            : parseProbeFixtures(params.fixtures);
        const isolation = parseProbeIsolation(params.isolation);
        const budget = parseProbeBudget(params.budget);
        const candidatePatches =
          current.targetKind === "tighten_verify_check"
            ? []
            : validateCandidatePatches([
                { path: current.targetPath, content: current.candidateContent },
              ]);
        const probe = await probeRunner!.run({
          fixtures,
          candidatePatches,
          isolation,
          budget,
          evidenceRefs: current.evidenceRefs.map((ref) => ref.evidenceId),
        });
        const candidate = candidateManager.attachProbeResult(candidateId, probe);
        broadcast("improve.candidate.updated", { candidate });
        auditCandidate(
          ws,
          "improve.candidates.probe",
          candidate.status === "probed" ? "IMPROVE_CANDIDATE_PROBED" : "IMPROVE_CANDIDATE_REJECTED",
          candidate,
          candidate.status === "probed" ? "allow" : "block"
        );
        sendResult(ws, id, { candidate, probe });
      } catch (err: unknown) {
        if (err instanceof ProbeRunnerError) {
          sendProbeError(ws, id, err);
          return;
        }
        sendCandidateError(ws, id, err);
      }
    },

    "improve.candidates.list"(ws, id) {
      sendResult(ws, id, { candidates: candidateManager.list() });
    },

    "improve.candidates.get"(ws, id, params) {
      const candidateId =
        typeof params.candidateId === "string" ? params.candidateId.trim() : "";
      if (!candidateId) {
        sendError(ws, id, -32602, "candidateId is required.");
        return;
      }
      const candidate = candidateManager.get(candidateId);
      if (!candidate) {
        sendError(ws, id, -32602, `Unknown candidate '${candidateId}'.`);
        return;
      }
      const probe = candidate.probeId ? probeRunner?.status(candidate.probeId) ?? null : null;
      const promotion =
        promotionManager?.list().find((row) => row.candidateId === candidate.candidateId) ?? null;
      sendResult(
        ws,
        id,
        buildCandidateView({
          workspaceRoot,
          snapshots,
          candidate,
          probe,
          promotion,
          promotions: promotionManager ?? null,
          lockdownActive: lockdown.active,
        })
      );
    },

    "improve.candidates.reject"(ws, id, params) {
      const candidateId =
        typeof params.candidateId === "string" ? params.candidateId.trim() : "";
      const reason =
        typeof params.reason === "string" && params.reason.trim()
          ? params.reason.trim()
          : "rejected by operator";
      if (!candidateId) {
        sendError(ws, id, -32602, "candidateId is required.");
        return;
      }
      try {
        if (lockdown.active) {
          throw new CandidateError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: candidate reject refused."
          );
        }
        const candidate = candidateManager.reject(candidateId, reason);
        broadcast("improve.candidate.updated", { candidate });
        auditCandidate(ws, "improve.candidates.reject", "IMPROVE_CANDIDATE_REJECTED", candidate, "block");
        sendResult(ws, id, { candidate });
      } catch (err: unknown) {
        sendCandidateError(ws, id, err);
      }
    },

    async "improve.promotions.promote"(ws, id, params) {
      const candidateId =
        typeof params.candidateId === "string" ? params.candidateId.trim() : "";
      const approvedBy =
        typeof params.approvedBy === "string" && params.approvedBy.trim()
          ? params.approvedBy.trim()
          : originFor(ws);
      if (!candidateId) {
        sendError(ws, id, -32602, "candidateId is required.");
        return;
      }
      try {
        assertOperatorMutation(ws, "improve.promotions.promote");
        if (lockdown.active) {
          throw new PromotionError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: promotion refused."
          );
        }
        const requiredShadowRuns =
          typeof params.requiredShadowRuns === "number" ? params.requiredShadowRuns : undefined;
        const promotion = await requirePromotionManager().promoteToShadow({
          candidateId,
          approvedBy,
          requiredShadowRuns,
          judgeVerdict: parseJudgeVerdict(params.judgeVerdict),
        });
        await reloadSkillsIfNeeded(promotion.targetPath);
        sendResult(ws, id, { promotion });
      } catch (err: unknown) {
        sendPromotionError(ws, id, err);
      }
    },

    async "improve.promotions.recordOutcome"(ws, id, params) {
      const promotionId =
        typeof params.promotionId === "string" ? params.promotionId.trim() : "";
      if (!promotionId) {
        sendError(ws, id, -32602, "promotionId is required.");
        return;
      }
      if (typeof params.passed !== "boolean") {
        sendError(ws, id, -32602, "passed boolean is required.");
        return;
      }
      try {
        assertOperatorMutation(ws, "improve.promotions.recordOutcome");
        if (lockdown.active) {
          throw new PromotionError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: shadow outcome refused."
          );
        }
        const promotion = await requirePromotionManager().recordShadowOutcome({
          promotionId,
          passed: params.passed,
          evidenceId: typeof params.evidenceId === "string" ? params.evidenceId : undefined,
          reason: typeof params.reason === "string" ? params.reason : undefined,
        });
        await reloadSkillsIfNeeded(promotion.targetPath);
        sendResult(ws, id, { promotion });
      } catch (err: unknown) {
        sendPromotionError(ws, id, err);
      }
    },

    async "improve.promotions.rollback"(ws, id, params) {
      const promotionId =
        typeof params.promotionId === "string" ? params.promotionId.trim() : "";
      const reason =
        typeof params.reason === "string" && params.reason.trim()
          ? params.reason.trim()
          : "manual operator rollback";
      if (!promotionId) {
        sendError(ws, id, -32602, "promotionId is required.");
        return;
      }
      try {
        assertOperatorMutation(ws, "improve.promotions.rollback");
        const requestedBy =
          typeof params.requestedBy === "string" && params.requestedBy.trim()
            ? params.requestedBy.trim()
            : originFor(ws);
        const promotion = await requirePromotionManager().rollback({
          promotionId,
          reason,
          requestedBy,
        });
        await reloadSkillsIfNeeded(promotion.targetPath);
        sendResult(ws, id, { promotion });
      } catch (err: unknown) {
        sendPromotionError(ws, id, err);
      }
    },

    "improve.promotions.noChange"(ws, id, params) {
      const candidateId =
        typeof params.candidateId === "string" ? params.candidateId.trim() : "";
      const reason =
        typeof params.reason === "string" && params.reason.trim()
          ? params.reason.trim()
          : "no change";
      if (!candidateId) {
        sendError(ws, id, -32602, "candidateId is required.");
        return;
      }
      try {
        assertOperatorMutation(ws, "improve.promotions.noChange");
        if (lockdown.active) {
          throw new PromotionError(
            "INTEGRITY_LOCKDOWN",
            "INTEGRITY_LOCKDOWN: no-change decision refused."
          );
        }
        const promotion = requirePromotionManager().recordNoChange({ candidateId, reason });
        sendResult(ws, id, { promotion });
      } catch (err: unknown) {
        sendPromotionError(ws, id, err);
      }
    },

    "improve.promotions.list"(ws, id) {
      try {
        sendResult(ws, id, { promotions: requirePromotionManager().list() });
      } catch (err: unknown) {
        sendPromotionError(ws, id, err);
      }
    },

    "improve.promotions.get"(ws, id, params) {
      const promotionId =
        typeof params.promotionId === "string" ? params.promotionId.trim() : "";
      if (!promotionId) {
        sendError(ws, id, -32602, "promotionId is required.");
        return;
      }
      try {
        const promotion = requirePromotionManager().get(promotionId);
        if (!promotion) {
          sendError(ws, id, -32602, `Unknown promotion '${promotionId}'.`);
          return;
        }
        const candidate = candidateManager.get(promotion.candidateId);
        const probe = probeRunner?.status(promotion.probeId) ?? null;
        sendResult(
          ws,
          id,
          buildPromotionView({
            workspaceRoot,
            snapshots,
            promotion,
            candidate,
            probe,
            promotions: promotionManager ?? null,
            lockdownActive: lockdown.active,
          })
        );
      } catch (err: unknown) {
        sendPromotionError(ws, id, err);
      }
    },

    "integrity.status"(ws, id) {
      sendResult(ws, id, currentIntegrityStatus());
    },

    "integrity.check"(ws, id) {
      sendResult(ws, id, evaluateIntegrity());
    },

    "snapshot.list"(ws, id) {
      sendResult(ws, id, { snapshots: snapshots.listSnapshots() });
    },

    async "snapshot.restore"(ws, id, params) {
      const snapshotId =
        typeof params.snapshotId === "string" ? params.snapshotId.trim() : "";
      if (!snapshotId) {
        sendError(ws, id, -32602, "snapshotId is required.");
        return;
      }
      const result = await restoreSnapshot(snapshotId, {
        workspaceRoot,
        auditLog: audit,
        sessionId: "gateway",
        agentId: originFor(ws),
      });
      if (result.restored) {
        if (typeof result.path === "string" && result.path.split(/[\\/]/)[0] === "skills") {
          await skills.reloadIndex();
          broadcast("skillsChanged", { ...skills.getDiscoverySnapshot() });
        }
        broadcast("snapshot.restored", {
          snapshotId: result.snapshotId,
          path: result.path,
          evidenceSha256: result.evidenceSha256,
        });
      }
      sendResult(ws, id, result);
    },

    "approval.list"(ws, id) {
      sendResult(ws, id, { approvals: approvals.list() });
    },

    "approval.respond"(ws, id, params) {
      const approvalId = typeof params.id === "string" ? params.id : "";
      const approved = params.approved;
      if (!approvalId || typeof approved !== "boolean") {
        sendError(ws, id, -32602, "id and boolean approved are required.");
        return;
      }
      const record = approvals.resolve(approvalId, approved);
      if (!record) {
        sendError(ws, id, -32602, "Unknown or already resolved approval.");
        return;
      }
      sendResult(ws, id, { resolved: true, approval: record });
    },

    async "agent.prompt"(ws, id, params) {
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      let userParts: ChatContentPart[] = [];
      try {
        userParts = parsePromptImages(params);
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "Invalid image input."
        );
        return;
      }
      const hasImages = userParts.some((part) => part.type === "image");
      if (!prompt.trim() && !hasImages) {
        sendError(ws, id, -32602, "prompt is required.");
        return;
      }
      if (hasImages && !injectedProvider) {
        try {
          providerRegistry.selectRoleForMessages(true);
        } catch (err: unknown) {
          sendError(
            ws,
            id,
            -32602,
            err instanceof Error ? err.message : "No vision-capable provider is configured."
          );
          return;
        }
      }
      try {
        assertIntegrityReady("agent.prompt");
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32001,
          err instanceof Error ? err.message : integrityLockdownMessage(lockdown)
        );
        return;
      }
      const parsedSession = parseSessionId(params.sessionId, "web");
      if (!parsedSession.ok) {
        sendError(ws, id, -32602, parsedSession.message);
        return;
      }
      const sessionId = parsedSession.sessionId;
      let promptProfile;
      try {
        promptProfile = resolvePromptAgent({
          store: agentStore,
          router: agentRouter,
          workspaceRoot,
          origin: originFor(ws),
          botId: params.botId,
          boundAgentId: connectionAgentIds.get(ws),
          agentId: typeof params.agentId === "string" ? params.agentId.trim() : undefined,
          topic: typeof params.topic === "string" ? params.topic : undefined,
          intent: typeof params.intent === "string" ? params.intent : undefined,
          text: prompt,
        });
      } catch (err: unknown) {
        sendAgentError(ws, id, err, "agent.prompt routing failed.");
        return;
      }
      const agentId = originFor(ws);
      if (params.botId !== undefined) {
        sendError(ws, id, -32602, "Use vanta.bots/v1 botChat.send for explicit bot turns.");
        return;
      }
      const promptContext = contextForProfile({
        store: agentStore,
        profile: promptProfile,
        backendWorkspaceRoot: workspaceRoot,
      });
      if (promptProfile.id === "primary") {
        promptContext.agentId = originFor(ws);
      }
      const runHumanTurn = async (controller: AbortController) => {
        if (controller.signal.aborted) {
          return cancelledTurnResult();
        }
        assertIntegrityReady("agent.prompt");
        return runtime.runTurn({
          sessionId,
          agentContext: promptContext,
          userPrompt: prompt,
          ...(userParts.length ? { userParts } : {}),
          settings,
          approvalSource: "agent.prompt",
          signal: controller.signal,
          extraTools: persistentDriver?.extraToolsFor(sessionId, "human_turn"),
          requestApproval: (req) =>
            approvals.request({
              ...req,
              agentId,
              sessionId,
              backend: approvalBackendForRequest(req.toolName, req.args),
              source: "agent.prompt",
              signal: controller.signal,
            }),
          onTextDelta: (delta) => {
            broadcast("agent.delta", { sessionId, delta });
          },
          turnHooks: {
            onToolCall: (call) => {
              broadcast("agent.tool", {
                sessionId,
                phase: "start",
                toolCallId: call.id,
                toolName: call.name,
                // Observers get a scrubbed copy. The tool still receives the original.
                args: redactSettingsValue(call.arguments, redactionSecrets),
              });
            },
            beforeToolExecute: ({ call }) => {
              broadcast("agent.tool", {
                sessionId,
                phase: "progress",
                toolCallId: call.id,
                toolName: call.name,
              });
            },
            afterToolExecute: ({ call, result: toolResult, error }) => {
              broadcast("agent.tool", {
                sessionId,
                phase: "result",
                toolCallId: call.id,
                toolName: call.name,
                result: toolResult,
                error,
              });
            },
          },
        });
      };
      const result = persistentDriver?.hasActiveRun(sessionId)
        ? await persistentDriver.enqueueHuman(sessionId, runHumanTurn)
        : await enqueueSessionTurn(sessionId, runHumanTurn);
      await flushEvidence();
      if (result.toolErrors?.length) {
        for (const toolError of result.toolErrors) {
          await captureFailureEvidence(evidenceServices, {
            source: "tool_error",
            sessionId,
            agentId,
            failureClass: toolError.failureClass,
            summary: toolError.message,
            toolName: toolError.toolName,
            trajectoryExcerpts: [
              {
                step: 1,
                kind: "tool_error",
                content: `${toolError.toolName}: ${toolError.message}`,
              },
            ],
          });
        }
      }
      if (result.usage) {
        try {
          observability.recordUsage({
            runId: sessionId,
            agentId,
            provider: activeResolved.id ?? "gateway",
            model: activeModel ?? "unknown",
            inputTokens: result.usage.promptTokens,
            outputTokens: result.usage.completionTokens,
          });
        } catch {
          // Observability writes must never fail a completed turn.
        }
      }
      sendResult(ws, id, result);
    },

    async "persistent.start"(ws, id, params) {
      try {
        const run = await persistentDriver!.start(params, originFor(ws));
        sendResult(ws, id, run);
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.start failed"
        );
      }
    },

    "persistent.status"(ws, id, params) {
      try {
        const sessionId =
          typeof params.sessionId === "string" ? params.sessionId : undefined;
        sendResult(ws, id, persistentDriver!.status(sessionId));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.status failed"
        );
      }
    },

    "persistent.list"(ws, id) {
      sendResult(ws, id, { runs: persistentDriver!.list() });
    },

    async "persistent.pause"(ws, id, params) {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      if (!sessionId) {
        sendError(ws, id, -32602, "sessionId is required.");
        return;
      }
      try {
        sendResult(ws, id, await persistentDriver!.pause(sessionId));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.pause failed"
        );
      }
    },

    async "persistent.resume"(ws, id, params) {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      if (!sessionId) {
        sendError(ws, id, -32602, "sessionId is required.");
        return;
      }
      try {
        sendResult(ws, id, await persistentDriver!.resume(sessionId, originFor(ws)));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.resume failed"
        );
      }
    },

    async "persistent.stop"(ws, id, params) {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      if (!sessionId) {
        sendError(ws, id, -32602, "sessionId is required.");
        return;
      }
      try {
        sendResult(ws, id, await persistentDriver!.stop(sessionId));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.stop failed"
        );
      }
    },

    "persistent.checkpoints"(ws, id, params) {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      if (!sessionId) {
        sendError(ws, id, -32602, "sessionId is required.");
        return;
      }
      try {
        sendResult(ws, id, persistentDriver!.checkpoints(sessionId));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.checkpoints failed"
        );
      }
    },

    async "persistent.rollback"(ws, id, params) {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      if (!sessionId) {
        sendError(ws, id, -32602, "sessionId is required.");
        return;
      }
      try {
        sendResult(
          ws,
          id,
          await persistentDriver!.rollback(sessionId, params, originFor(ws))
        );
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "persistent.rollback failed"
        );
      }
    },

    "workflows.discover"(ws, id) {
      sendResult(ws, id, { workflows: workflowRunner!.discover() });
    },

    "workflows.validate"(ws, id, params) {
      const filePath =
        typeof params.path === "string"
          ? params.path
          : typeof params.file === "string"
            ? params.file
            : "";
      if (!filePath) {
        sendError(ws, id, -32602, "path is required.");
        return;
      }
      const inputs =
        params.inputs && typeof params.inputs === "object" && !Array.isArray(params.inputs)
          ? (params.inputs as Record<string, unknown>)
          : undefined;
      sendResult(ws, id, workflowRunner!.validate(filePath, inputs));
    },

    async "workflows.run"(ws, id, params) {
      const filePath =
        typeof params.path === "string"
          ? params.path
          : typeof params.file === "string"
            ? params.file
            : "";
      if (!filePath) {
        sendError(ws, id, -32602, "path is required.");
        return;
      }
      const inputs =
        params.inputs && typeof params.inputs === "object" && !Array.isArray(params.inputs)
          ? (params.inputs as Record<string, unknown>)
          : {};
      try {
        const run = await workflowRunner!.run({
          path: filePath,
          inputs,
          sessionId: "gateway",
          agentId: originFor(ws),
        });
        sendResult(ws, id, run);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "workflows.run failed";
        const code =
          err instanceof WorkflowError && err.code === "INTEGRITY_LOCKDOWN"
            ? -32001
            : -32602;
        sendError(ws, id, code, message);
      }
    },

    "workflows.status"(ws, id, params) {
      const runId =
        typeof params.runId === "string"
          ? params.runId
          : typeof params.id === "string"
            ? params.id
            : "";
      if (!runId) {
        sendError(ws, id, -32602, "runId is required.");
        return;
      }
      try {
        sendResult(ws, id, workflowRunner!.status(runId));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "workflows.status failed"
        );
      }
    },

    "workflows.listRuns"(ws, id, params) {
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : undefined;
      sendResult(ws, id, { runs: workflowRunner!.listRuns(limit) });
    },

    "workflows.cancel"(ws, id, params) {
      const runId =
        typeof params.runId === "string"
          ? params.runId
          : typeof params.id === "string"
            ? params.id
            : "";
      if (!runId) {
        sendError(ws, id, -32602, "runId is required.");
        return;
      }
      try {
        sendResult(ws, id, workflowRunner!.cancel(runId));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "workflows.cancel failed"
        );
      }
    },

    async "vcs.worktree.create"(ws, id, params) {
      try {
        const runId = typeof params.runId === "string" ? params.runId : undefined;
        sendResult(
          ws,
          id,
          await vcsService!.create({
            runId,
            sessionId: "gateway",
            agentId: originFor(ws),
          })
        );
      } catch (err: unknown) {
        sendVcsError(ws, id, err, "vcs.worktree.create failed");
      }
    },

    "vcs.worktree.list"(ws, id) {
      try {
        sendResult(ws, id, {
          worktrees: vcsService!.list({
            sessionId: "gateway",
            agentId: originFor(ws),
          }),
        });
      } catch (err: unknown) {
        sendVcsError(ws, id, err, "vcs.worktree.list failed");
      }
    },

    async "vcs.worktree.diff"(ws, id, params) {
      const runId = typeof params.runId === "string" ? params.runId : "";
      if (!runId) {
        sendError(ws, id, -32602, "runId is required.");
        return;
      }
      try {
        sendResult(
          ws,
          id,
          await vcsService!.diff({
            runId,
            remote: typeof params.remote === "string" ? params.remote : undefined,
            ref: typeof params.ref === "string" ? params.ref : undefined,
            sessionId: "gateway",
            agentId: originFor(ws),
          })
        );
      } catch (err: unknown) {
        sendVcsError(ws, id, err, "vcs.worktree.diff failed");
      }
    },

    async "vcs.worktree.commit"(ws, id, params) {
      const runId = typeof params.runId === "string" ? params.runId : "";
      const message = typeof params.message === "string" ? params.message : "";
      if (!runId || !message) {
        sendError(ws, id, -32602, "runId and message are required.");
        return;
      }
      const paths = Array.isArray(params.paths)
        ? params.paths.filter((item): item is string => typeof item === "string")
        : undefined;
      try {
        sendResult(
          ws,
          id,
          await vcsService!.commit({
            runId,
            message,
            paths,
            sessionId: "gateway",
            agentId: originFor(ws),
          })
        );
      } catch (err: unknown) {
        sendVcsError(ws, id, err, "vcs.worktree.commit failed");
      }
    },

    async "vcs.worktree.remove"(ws, id, params) {
      const runId = typeof params.runId === "string" ? params.runId : "";
      if (!runId) {
        sendError(ws, id, -32602, "runId is required.");
        return;
      }
      try {
        sendResult(
          ws,
          id,
          await vcsService!.remove({
            runId,
            sessionId: "gateway",
            agentId: originFor(ws),
          })
        );
      } catch (err: unknown) {
        sendVcsError(ws, id, err, "vcs.worktree.remove failed");
      }
    },

    async "vcs.remotePush"(ws, id, params) {
      const runId = typeof params.runId === "string" ? params.runId : "";
      if (!runId) {
        sendError(ws, id, -32602, "runId is required.");
        return;
      }
      try {
        sendResult(
          ws,
          id,
          await vcsService!.remotePush({
            runId,
            remote: typeof params.remote === "string" ? params.remote : undefined,
            ref: typeof params.ref === "string" ? params.ref : undefined,
            sessionId: "gateway",
            agentId: originFor(ws),
          })
        );
      } catch (err: unknown) {
        sendVcsError(ws, id, err, "vcs.remotePush failed");
      }
    },

    async "chat.send"(ws, id, params) {
      await handlers["agent.prompt"](ws, id, params);
    },

    "agent.cancel"(ws, id, params) {
      const parsedSession = parseSessionId(
        typeof params.sessionId === "string" ? params.sessionId.trim() : params.sessionId
      );
      if (!parsedSession.ok) {
        sendError(ws, id, -32602, parsedSession.message);
        return;
      }
      const sessionId = parsedSession.sessionId;
      const cancelled = cancelSessionTurns(sessionId);
      if (cancelled) {
        audit.append({
          sessionId,
          agentId: originFor(ws),
          toolName: "agent.cancel",
          hookId: "runtime",
          outcome: "block",
          code: "TURN_CANCELLED",
          reason: "Active turn cancelled",
        });
        broadcast("agent.cancelled", { sessionId });
      }
      sendResult(ws, id, { cancelled, sessionId });
    },

    "skills.list"(ws, id) {
      sendResult(ws, id, skills.getDiscoverySnapshot());
    },

    "skills.imported"(ws, id) {
      const snapshot = skills.getDiscoverySnapshot();
      sendResult(ws, id, {
        skills: listImportedSkills(snapshot.skills as SkillSummary[]),
      });
    },

    async "skills.get"(ws, id, params) {
      const name = typeof params.name === "string" ? params.name.trim() : "";
      if (!name) {
        sendError(ws, id, -32602, "name is required.");
        return;
      }
      const layer = isSkillLayer(params.layer) ? params.layer : undefined;
      try {
        sendResult(ws, id, await skills.getSkill(name, layer));
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : `Skill not found: '${name}'`
        );
      }
    },

    async "skills.validate"(ws, id, params) {
      const draftName = typeof params.name === "string" ? params.name.trim() : "";
      const draftContent = typeof params.content === "string" ? params.content : "";
      if (draftName || typeof params.content === "string") {
        if (!draftName || typeof params.content !== "string") {
          sendError(ws, id, -32602, "name and content are required to validate a draft.");
          return;
        }
        const result = await skills.validateDraft(draftName, draftContent);
        sendResult(ws, id, {
          ok: result.ok,
          name: result.name,
          errors: result.ok ? [] : result.errors,
          ...(result.ok
            ? { frontmatter: result.frontmatter, body: result.body }
            : {}),
        });
        return;
      }
      await skills.reloadIndex();
      const snapshot = skills.getDiscoverySnapshot();
      sendResult(ws, id, {
        ok: snapshot.invalidSkills.length === 0,
        ...snapshot,
      });
    },

    async "skills.save"(ws, id, params) {
      await saveOperatorSkill(ws, id, params);
    },

    async "skills.import"(ws, id, params) {
      const sourceDir =
        typeof params.sourceDir === "string" ? params.sourceDir.trim() : "";
      if (!sourceDir) {
        sendError(ws, id, -32602, "sourceDir is required.");
        return;
      }
      const targetDir =
        typeof params.targetDir === "string" && params.targetDir.trim()
          ? path.resolve(params.targetDir.trim())
          : path.join(workspaceRoot, "skills");
      let workspaceReal: string;
      let targetResolved: string;
      try {
        workspaceReal = fs.realpathSync(workspaceRoot);
        if (params.dryRun !== true) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
        if (fs.existsSync(targetDir)) {
          targetResolved = fs.realpathSync(targetDir);
        } else {
          const parentReal = fs.realpathSync(path.dirname(targetDir));
          targetResolved = path.join(parentReal, path.basename(targetDir));
        }
      } catch {
        sendError(ws, id, -32602, "targetDir must stay inside the workspace.");
        return;
      }
      const relativeTarget = path.relative(workspaceReal, targetResolved);
      if (
        targetResolved !== workspaceReal &&
        (relativeTarget === ".." ||
          relativeTarget.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relativeTarget))
      ) {
        sendError(ws, id, -32602, "targetDir must stay inside the workspace.");
        return;
      }
      try {
        const requireSignedIndex = settings.skills.requireSignedIndex !== false;
        let verifiedEntries;
        if (requireSignedIndex) {
          const verified = verifySignedIndex(params.envelope ?? params.index, indexTrust, {
            requireSigned: true,
            audit,
            sessionId: "gateway",
            agentId: originFor(ws),
          });
          if (!verified.ok) {
            sendError(ws, id, -32000, `${verified.code}: ${verified.reason}`);
            return;
          }
          verifiedEntries = verified.verifiedEntries;
          const sourceResolved = path.resolve(sourceDir);
          for (const entry of verifiedEntries) {
            const skillDir = path.join(
              sourceResolved,
              entry.relativePath ?? entry.id
            );
            if (fs.existsSync(path.join(skillDir, "SKILL.md"))) {
              try {
                const digest = digestSkillDirectory(skillDir);
                if (digest.toLowerCase() !== entry.sha256.toLowerCase()) {
                  sendError(
                    ws,
                    id,
                    -32000,
                    `INDEX_DIGEST_MISMATCH: skill '${entry.id}' digest does not match the signed index.`
                  );
                  return;
                }
              } catch {
                // Path-escape and unreadable trees are rejected by importSkillLibrary.
              }
            }
          }
        }
        const report = await importSkillLibrary(path.resolve(sourceDir), targetResolved, {
          dryRun: params.dryRun === true,
          overwrite: params.overwrite === true,
          strict: params.strict !== false,
          requireSignedIndex,
          verifiedEntries,
          audit,
          sessionId: "gateway",
          agentId: originFor(ws),
          workspaceRoot,
        });
        if (!report.dryRun && report.imported.length > 0) {
          await skills.reloadIndex();
        }
        sendResult(ws, id, report);
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32603,
          err instanceof Error ? err.message : "skills.import failed."
        );
      }
    },

    "index.keys.list"(ws, id) {
      sendResult(ws, id, {
        ok: true,
        keys: indexTrust.listKeys(),
        lastVerification: lastIndexVerification,
      });
    },

    "index.keys.add"(ws, id, params) {
      const keyId = typeof params.keyId === "string" ? params.keyId.trim() : "";
      const publicKeyPem =
        typeof params.publicKeyPem === "string" ? params.publicKeyPem : "";
      if (!keyId || !publicKeyPem) {
        sendError(ws, id, -32602, "keyId and publicKeyPem are required.");
        return;
      }
      try {
        sendResult(ws, id, { ok: true, key: indexTrust.addKey(keyId, publicKeyPem) });
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "index.keys.add failed."
        );
      }
    },

    "index.keys.revoke"(ws, id, params) {
      const keyId = typeof params.keyId === "string" ? params.keyId.trim() : "";
      if (!keyId) {
        sendError(ws, id, -32602, "keyId is required.");
        return;
      }
      try {
        sendResult(ws, id, { ok: true, key: indexTrust.revokeKey(keyId) });
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "index.keys.revoke failed."
        );
      }
    },

    "index.verify"(ws, id, params) {
      const envelope = params.envelope ?? params;
      const artifacts = Array.isArray(params.artifacts)
        ? (params.artifacts as IndexArtifactInput[])
        : undefined;
      const result = verifySignedIndex(envelope, indexTrust, {
        requireSigned:
          params.requireSigned === false
            ? settings.skills.requireSignedIndex === false
            : true,
        artifacts,
        artifactRoot:
          typeof params.artifactRoot === "string" ? params.artifactRoot : undefined,
        audit,
        sessionId: "gateway",
        agentId: originFor(ws),
      });
      lastIndexVerification = result.ok
        ? {
            ok: true,
            code: result.code,
            keyId: result.keyId,
            verifiedAt: new Date().toISOString(),
          }
        : {
            ok: false,
            code: result.code,
            reason: result.reason,
            verifiedAt: new Date().toISOString(),
          };
      sendResult(ws, id, result);
    },

    "observability.timeline.list"(ws, id, params) {
      try {
        sendResult(ws, id, {
          spans: observability.listSpans({
            runId: typeof params.runId === "string" ? params.runId : undefined,
            agentId: typeof params.agentId === "string" ? params.agentId : undefined,
            since: typeof params.since === "string" ? params.since : undefined,
            until: typeof params.until === "string" ? params.until : undefined,
            limit: typeof params.limit === "number" ? params.limit : undefined,
          }),
        });
      } catch (err: unknown) {
        sendObservabilityError(ws, id, err, "observability.timeline.list failed.");
      }
    },

    "observability.timeline.getRun"(ws, id, params) {
      const runId = typeof params.runId === "string" ? params.runId.trim() : "";
      if (!runId) {
        sendError(ws, id, -32602, "runId is required.");
        return;
      }
      try {
        sendResult(ws, id, observability.getRun(runId));
      } catch (err: unknown) {
        sendObservabilityError(ws, id, err, "observability.timeline.getRun failed.");
      }
    },

    "observability.usage.record"(ws, id, params) {
      try {
        sendResult(
          ws,
          id,
          observability.recordUsage({
            runId: typeof params.runId === "string" ? params.runId : "",
            agentId: typeof params.agentId === "string" ? params.agentId : undefined,
            provider: typeof params.provider === "string" ? params.provider : "",
            model: typeof params.model === "string" ? params.model : "",
            inputTokens:
              typeof params.inputTokens === "number" ? params.inputTokens : undefined,
            outputTokens:
              typeof params.outputTokens === "number" ? params.outputTokens : undefined,
            cachedTokens:
              typeof params.cachedTokens === "number" ? params.cachedTokens : undefined,
            estimatedCostUsd:
              typeof params.estimatedCostUsd === "number"
                ? params.estimatedCostUsd
                : undefined,
            recordedAt:
              typeof params.recordedAt === "string" ? params.recordedAt : undefined,
          })
        );
      } catch (err: unknown) {
        sendObservabilityError(ws, id, err, "observability.usage.record failed.");
      }
    },

    "observability.usage.summary"(ws, id, params) {
      try {
        sendResult(
          ws,
          id,
          observability.usageSummary({
            agentId: typeof params.agentId === "string" ? params.agentId : undefined,
            model: typeof params.model === "string" ? params.model : undefined,
            provider: typeof params.provider === "string" ? params.provider : undefined,
            since: typeof params.since === "string" ? params.since : undefined,
            until: typeof params.until === "string" ? params.until : undefined,
          })
        );
      } catch (err: unknown) {
        sendObservabilityError(ws, id, err, "observability.usage.summary failed.");
      }
    },

    async skill_write(ws, id, params) {
      await saveOperatorSkill(ws, id, params);
    },

    "plugins.list"(ws, id) {
      sendResult(ws, id, { ok: true, plugins: plugins.list() });
    },

    "plugins.get"(ws, id, params) {
      const pluginId = typeof params.id === "string" ? params.id.trim() : "";
      if (!pluginId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        sendResult(ws, id, { ok: true, plugin: plugins.get(pluginId) });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    "plugins.validate"(ws, id, params) {
      const pluginDir = typeof params.dir === "string" ? params.dir.trim() : "";
      if (!pluginDir) {
        sendError(ws, id, -32602, "dir is required.");
        return;
      }
      const bundled = params.bundled === true;
      sendResult(ws, id, plugins.validate(pluginDir, { bundled }));
    },

    "plugins.install"(ws, id, params) {
      const sourceDir =
        typeof params.sourceDir === "string"
          ? params.sourceDir.trim()
          : typeof params.dir === "string"
            ? params.dir.trim()
            : "";
      if (!sourceDir) {
        sendError(ws, id, -32602, "sourceDir is required.");
        return;
      }
      try {
        const plugin = plugins.install(sourceDir, {
          bundled: params.bundled === true,
          actor: originFor(ws),
        });
        sendResult(ws, id, { ok: true, plugin });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    async "plugins.enable"(ws, id, params) {
      const pluginId = typeof params.id === "string" ? params.id.trim() : "";
      if (!pluginId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        const approvedPermissions = parseApprovedPermissions(params.approvedPermissions);
        const review = plugins.reviewEnable(pluginId, approvedPermissions);
        const plugin = await plugins.enable(pluginId, {
          approvedPermissions,
          actor: originFor(ws),
        });
        syncPlugins();
        sendResult(ws, id, { ok: true, plugin, review });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    async "plugins.disable"(ws, id, params) {
      const pluginId = typeof params.id === "string" ? params.id.trim() : "";
      if (!pluginId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        const plugin = await plugins.disable(pluginId, {
          reason: typeof params.reason === "string" ? params.reason : "operator_disabled",
          actor: originFor(ws),
        });
        syncPlugins();
        sendResult(ws, id, { ok: true, plugin });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    async "plugins.remove"(ws, id, params) {
      const pluginId = typeof params.id === "string" ? params.id.trim() : "";
      if (!pluginId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      try {
        const result = await plugins.remove(pluginId, { actor: originFor(ws) });
        syncPlugins();
        sendResult(ws, id, { ok: true, ...result });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    async "plugins.health"(ws, id, params) {
      const pluginId = typeof params.id === "string" ? params.id.trim() : "";
      try {
        const reports = await plugins.checkHealth(pluginId || undefined);
        syncPlugins();
        const ok = reports.every((report) => report.ok);
        sendResult(ws, id, { ok, reports });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    "plugins.extensions"(ws, id) {
      sendResult(ws, id, { ok: true, extensions: plugins.extensions.snapshot() });
    },

    "plugins.providers.list"(ws, id) {
      sendResult(ws, id, {
        ok: true,
        providers: plugins.extensions.providers.list(),
      });
    },

    "plugins.ui.list"(ws, id) {
      sendResult(ws, id, { ok: true, panels: plugins.extensions.ui.list() });
    },

    "plugins.ui.get"(ws, id, params) {
      const pluginId = typeof params.pluginId === "string" ? params.pluginId.trim() : "";
      const panelId =
        typeof params.panelId === "string"
          ? params.panelId.trim()
          : typeof params.id === "string"
            ? params.id.trim()
            : "";
      if (!pluginId || !panelId) {
        sendError(ws, id, -32602, "pluginId and panelId are required.");
        return;
      }
      try {
        sendResult(ws, id, {
          ok: true,
          panel: plugins.extensions.ui.get(pluginId, panelId),
        });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    "plugins.ui.message"(ws, id, params) {
      const pluginId = typeof params.pluginId === "string" ? params.pluginId.trim() : "";
      const panelId = typeof params.panelId === "string" ? params.panelId.trim() : "";
      const method = typeof params.method === "string" ? params.method.trim() : "";
      if (!pluginId || !panelId || !method) {
        sendError(ws, id, -32602, "pluginId, panelId, and method are required.");
        return;
      }
      try {
        const panel = plugins.extensions.ui.find(pluginId, panelId);
        if (!panel) {
          sendResult(ws, id, {
            ok: false,
            code: "PLUGIN_EXTENSION_INVALID",
            error: `UI panel '${panelId}' is not active.`,
          });
          return;
        }
        const result = handleUiBridgeMessage(panel, method, params.params);
        sendResult(ws, id, { ok: true, result });
      } catch (err: unknown) {
        sendPluginError(ws, id, err);
      }
    },

    "sources.list"(ws, id) {
      sendResult(ws, id, { sources: registry.listSources() });
    },

    async "sources.ingest"(ws, id, params) {
      const title = typeof params.title === "string" ? params.title.trim() : "";
      const text = typeof params.text === "string" ? params.text : "";
      if (!title || !text.trim()) {
        sendError(ws, id, -32602, "title and text are required.");
        return;
      }
      const sourceId =
        typeof params.id === "string" && params.id.trim().length > 0
          ? params.id.trim()
          : nextSourceId();
      const uri =
        typeof params.uri === "string" && params.uri.trim().length > 0
          ? params.uri.trim()
          : `vanta://sources/${sourceId}`;
      const version =
        typeof params.version === "string" ? params.version : undefined;
      const effectiveDate =
        typeof params.effectiveDate === "string"
          ? params.effectiveDate
          : undefined;
      const gate = await authorizeOperatorAction(
        "sources.ingest",
        "filesystem.writeWorkspace",
        {
          id: sourceId,
          title,
          uri,
          version,
          effectiveDate,
          text,
        }
      );
      if (!gate.allowed) {
        sendError(ws, id, -32000, gate.reason);
        return;
      }
      try {
        const result = registry.ingestText({
          id: sourceId,
          title,
          text,
          uri,
          version,
          effectiveDate,
          // Provenance comes from the authenticated gateway session, never
          // from caller-supplied request fields.
          approvedBy: "operator",
          approvedAt: new Date().toISOString(),
        });
        broadcast("sourcesChanged", { sources: registry.listSources() });
        sendResult(ws, id, {
          source: result.source,
          chunkCount: result.chunkCount,
          sources: registry.listSources(),
        });
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "Invalid source payload."
        );
      }
    },

    async "sources.remove"(ws, id, params) {
      const sourceId = typeof params.id === "string" ? params.id : "";
      if (!sourceId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const gate = await authorizeOperatorAction(
        "sources.remove",
        "filesystem.writeWorkspace",
        { id: sourceId }
      );
      if (!gate.allowed) {
        sendError(ws, id, -32000, gate.reason);
        return;
      }
      const removed = registry.removeSource(sourceId);
      broadcast("sourcesChanged", { sources: registry.listSources() });
      sendResult(ws, id, { removed, sources: registry.listSources() });
    },

    async "memory.search"(ws, id, params) {
      const query = typeof params.query === "string" ? params.query : "";
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : 10;
      const mode = params.mode === "hybrid" ? "hybrid" : "fts";
      if (mode === "hybrid") {
        sendResult(ws, id, {
          hits: await memory.searchSessionsHybrid(query, limit),
          mode,
          sqliteVec: memory.sqliteVecStatus(),
        });
        return;
      }
      sendResult(ws, id, { hits: memory.searchSessions(query, limit), mode });
    },

    "sessions.list"(ws, id, params) {
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : 50;
      sendResult(ws, id, { sessions: memory.listSessions(limit) });
    },

    async "sessions.get"(ws, id, params) {
      const parsedSession = parseSessionId(params.sessionId);
      if (!parsedSession.ok) {
        sendError(ws, id, -32602, parsedSession.message);
        return;
      }
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : undefined;
      const offset =
        typeof params.offset === "number" && Number.isFinite(params.offset)
          ? params.offset
          : undefined;
      try {
        const page = await memory.getTranscript(parsedSession.sessionId, {
          limit,
          offset,
        });
        sendResult(ws, id, page);
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "Invalid sessionId."
        );
      }
    },

    "sessions.search"(ws, id, params) {
      const query = typeof params.query === "string" ? params.query : "";
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : 10;
      sendResult(ws, id, { hits: memory.searchSessions(query, limit) });
    },

    "cron.list"(ws, id) {
      sendResult(ws, id, { jobs: scheduler.listJobs() });
    },

    async "cron.create"(ws, id, params) {
      const name = typeof params.name === "string" ? params.name.trim() : "";
      const cronExpr = typeof params.cronExpr === "string" ? params.cronExpr : "";
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      if (!name || !cronExpr || !prompt.trim()) {
        sendError(ws, id, -32602, "name, cronExpr and prompt are required.");
        return;
      }
      let missedRunPolicy: "skip" | "run_once" | "catch_up" | undefined;
      if (params.missedRunPolicy === undefined) {
        missedRunPolicy = undefined;
      } else if (
        params.missedRunPolicy === "skip" ||
        params.missedRunPolicy === "run_once" ||
        params.missedRunPolicy === "catch_up"
      ) {
        missedRunPolicy = params.missedRunPolicy;
      } else {
        sendError(ws, id, -32602, "missedRunPolicy must be skip, run_once, or catch_up.");
        return;
      }
      let maxCatchUpRuns: number | undefined;
      if (params.maxCatchUpRuns === undefined) {
        maxCatchUpRuns = undefined;
      } else if (
        typeof params.maxCatchUpRuns === "number" &&
        Number.isInteger(params.maxCatchUpRuns)
      ) {
        maxCatchUpRuns = params.maxCatchUpRuns;
      } else {
        sendError(ws, id, -32602, "maxCatchUpRuns must be an integer.");
        return;
      }
      const deliverTo = parseDeliverTo(params.deliverTo);
      if (params.deliverTo !== undefined && !deliverTo) {
        sendError(ws, id, -32602, "deliverTo requires channelId and recipient.");
        return;
      }
      const result = await scheduler.createJob({
        agentId: "operator",
        sessionId: "gateway",
        name,
        cronExpr,
        timezone:
          typeof params.timezone === "string" ? params.timezone : undefined,
        prompt,
        regulatoryMode: params.regulatoryMode === true,
        gateRegulatoryMode: settings.regulatory.enabled,
        targetChannel:
          typeof params.targetChannel === "string" ? params.targetChannel : "web",
        targetRecipient:
          typeof params.targetRecipient === "string"
            ? params.targetRecipient
            : undefined,
        deliverTo,
        missedRunPolicy,
        maxCatchUpRuns,
      });
      if (result.created) broadcast("cronChanged", { jobs: scheduler.listJobs() });
      sendResult(ws, id, result);
    },

    async "cron.delete"(ws, id, params) {
      const jobId = typeof params.id === "string" ? params.id : "";
      if (!jobId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const result = await scheduler.deleteJob(
        jobId,
        schedulerGateContext()
      );
      if (result.deleted) broadcast("cronChanged", { jobs: scheduler.listJobs() });
      sendResult(ws, id, {
        deleted: result.deleted,
        blockedReason: result.blockedReason,
        jobs: scheduler.listJobs(),
      });
    },

    async "cron.setEnabled"(ws, id, params) {
      const jobId = typeof params.id === "string" ? params.id : "";
      const enabled = params.enabled;
      if (!jobId || typeof enabled !== "boolean") {
        sendError(ws, id, -32602, "id and boolean enabled are required.");
        return;
      }
      const result = await scheduler.setEnabled(
        jobId,
        enabled,
        schedulerGateContext()
      );
      if (result.updated) broadcast("cronChanged", { jobs: scheduler.listJobs() });
      sendResult(ws, id, {
        updated: result.updated,
        blockedReason: result.blockedReason,
        jobs: scheduler.listJobs(),
      });
    },

    async "cron.trigger"(ws, id, params) {
      const jobId = typeof params.id === "string" ? params.id : "";
      if (!jobId) {
        sendError(ws, id, -32602, "id is required.");
        return;
      }
      const result = await scheduler.triggerJob(
        jobId,
        schedulerGateContext()
      );
      sendResult(ws, id, result);
    },

    "scheduler.history"(ws, id, params) {
      const jobId = typeof params.jobId === "string" ? params.jobId : undefined;
      const status = parseRunStatus(params.status);
      if (params.status !== undefined && !status) {
        sendError(ws, id, -32602, "Unknown run status.");
        return;
      }
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : undefined;
      try {
        sendResult(ws, id, {
          runs: scheduler.listRuns({
            jobId,
            status,
            limit,
          }),
        });
      } catch (err: unknown) {
        sendError(
          ws,
          id,
          -32602,
          err instanceof Error ? err.message : "Invalid history filter."
        );
      }
    },

    "scheduler.receipts"(ws, id, params) {
      const receiptId =
        typeof params.receiptId === "string" ? params.receiptId.trim() : "";
      if (receiptId) {
        sendResult(ws, id, { receipt: scheduler.getReceipt(receiptId) ?? null });
        return;
      }
      const jobId = typeof params.jobId === "string" ? params.jobId : undefined;
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? params.limit
          : undefined;
      sendResult(ws, id, { receipts: scheduler.listReceipts({ jobId, limit }) });
    },

    async "scheduler.missed"(ws, id, params) {
      const jobId = typeof params.jobId === "string" ? params.jobId : undefined;
      if (params.reconcile === true) {
        const reconciled = await scheduler.reconcileMissed(jobId);
        sendResult(ws, id, {
          reconciled: reconciled.jobs,
          missed: scheduler.inspectMissed(jobId),
        });
        return;
      }
      sendResult(ws, id, { missed: scheduler.inspectMissed(jobId) });
    },

    "subagent.list"(ws, id) {
      sendResult(ws, id, {
        subagents: [...(generalSubagents?.list() ?? []), ...subagents.list()],
      });
    },

    "subagent.status"(ws, id, params) {
      const subagentId =
        typeof params.subagentId === "string"
          ? params.subagentId
          : typeof params.id === "string"
            ? params.id
            : "";
      if (!subagentId) {
        sendError(ws, id, -32602, "subagentId is required.");
        return;
      }
      const general = generalSubagents?.status(subagentId);
      if (general) {
        sendResult(ws, id, general);
        return;
      }
      const legacy = subagents.get(subagentId);
      if (!legacy) {
        sendError(ws, id, -32000, `Unknown subagent: ${subagentId}`);
        return;
      }
      sendResult(ws, id, subagents.toPublic(legacy));
    },

    async "subagent.spawn"(ws, id, params) {
      if (isGeneralizedSpawnParams(params)) {
        try {
          const spawned = await generalSubagents!.spawn(params, originFor(ws), {
            wait: params.wait === false ? false : true,
          });
          sendResult(ws, id, {
            spawned: true,
            subagent: generalSubagents!.toPublic(spawned.record),
            output: spawned.output ?? null,
          });
        } catch (err: unknown) {
          sendError(
            ws,
            id,
            -32000,
            err instanceof Error ? err.message : "Subagent spawn failed"
          );
        }
        return;
      }
      const task = typeof params.task === "string" ? params.task.trim() : "";
      if (!task) {
        sendError(ws, id, -32602, "task is required.");
        return;
      }
      const role: SubagentRole = params.role === "defender" ? "defender" : "worker";
      const rawBackend =
        typeof params.backendKind === "string"
          ? params.backendKind
          : role === "defender"
            ? "docker"
            : "local";
      if (rawBackend !== "local" && rawBackend !== "docker" && rawBackend !== "ssh") {
        sendError(ws, id, -32602, "backendKind must be 'local', 'docker', or 'ssh'.");
        return;
      }
      const result = await subagents.spawn({
        agentId: originFor(ws),
        sessionId:
          typeof params.sessionId === "string" && params.sessionId.length > 0
            ? params.sessionId
            : "gateway",
        task,
        backendKind: rawBackend,
        role,
        regulatoryMode: settings.regulatory.enabled,
        wait: params.wait === false ? false : role === "defender",
        approval: (request) =>
          approvals.request({
            toolName: request.toolName,
            args: request.args,
            summary: request.summary,
            riskLevel: request.riskLevel,
            agentId: originFor(ws),
            sessionId: "gateway",
            backend: rawBackend,
            source: "subagent.spawn",
          }),
      });
      if (!result.spawned || !result.run) {
        sendError(ws, id, -32000, result.blockedReason ?? "Subagent spawn failed");
        return;
      }
      sendResult(ws, id, {
        spawned: true,
        subagent: subagents.toPublic(result.run),
        report: result.report ?? result.run.report ?? null,
      });
    },

    async "subagent.kill"(ws, id, params) {
      const subagentId =
        typeof params.subagentId === "string" ? params.subagentId : "";
      if (!subagentId) {
        sendError(ws, id, -32602, "subagentId is required.");
        return;
      }
      if (generalSubagents?.status(subagentId)) {
        const result = await generalSubagents.kill(
          subagentId,
          typeof params.reason === "string" ? params.reason : "operator kill switch",
          originFor(ws)
        );
        if (!result.killed) {
          sendError(ws, id, -32000, result.reason ?? "Subagent kill failed");
          return;
        }
        sendResult(ws, id, result);
        return;
      }
      const result = await subagents.kill(subagentId, {
        sessionId: "gateway",
        agentId: originFor(ws),
        reason: typeof params.reason === "string" ? params.reason : undefined,
      });
      if (!result.killed) {
        sendError(ws, id, -32000, result.reason ?? "Subagent kill failed");
        return;
      }
      sendResult(ws, id, result);
    },

    async "subagent.killAll"(ws, id, params) {
      const reason =
        typeof params.reason === "string" ? params.reason : "operator kill switch";
      const general = await generalSubagents!.killAll(reason, originFor(ws));
      const legacyIds = subagents.listActive().map((run) => run.runId);
      for (const legacyId of legacyIds) {
        await subagents.kill(legacyId, {
          sessionId: "gateway",
          agentId: originFor(ws),
          reason,
        });
      }
      sendResult(ws, id, {
        killed: [...general.killed, ...legacyIds],
      });
    },
  };
  Object.setPrototypeOf(handlers, null);

  wss.on("connection", (ws, req) => {
    if (!authorizedUpgrades.has(req)) {
      const provided = extractToken({
        headers: req.headers as Record<string, unknown>,
        url: req.url,
      });
      if (!tokenMatches(provided, token)) {
        ws.close(4001, "Unauthorized");
        return;
      }
    }

    const boundAgentId = ticketAgentIds.get(req);
    connectionOrigins.set(
      ws,
      stampConnectionOrigin({
        boundAgentId,
        protocol: req.headers["sec-websocket-protocol"],
        callerHeader: req.headers[ACP_CALLER_HEADER],
      })
    );
    if (boundAgentId) {
      connectionAgentIds.set(ws, boundAgentId);
    }
    clients.add(ws);

    ws.on("close", () => {
      clients.delete(ws);
    });

    ws.on("message", (raw) => {
      let request: RpcRequest;
      try {
        request = JSON.parse(raw.toString()) as RpcRequest;
      } catch {
        sendError(ws, null, -32700, "Parse error: invalid JSON.");
        return;
      }

      if (!request || typeof request !== "object" || typeof request.method !== "string") {
        sendError(ws, request?.id ?? null, -32600, "Invalid Request.");
        return;
      }

      const params = sanitizeRpcParams(request.params);

      const handler = lookupRpcHandler(handlers, request.method);
      if (!handler) {
        sendError(ws, request.id, -32601, `Method not found: ${request.method}`);
        return;
      }

      const accessError = rpcAccessError(originFor(ws), request.method);
      if (accessError) {
        sendError(ws, request.id, -32003, accessError);
        return;
      }

      if (!isForensicOrRecoveryRpc(request.method)) {
        try {
          if (lockdown.active) {
            throw new Error(integrityLockdownMessage(lockdown));
          }
          assertIntegrityReady(request.method);
        } catch (err: unknown) {
          sendError(
            ws,
            request.id,
            -32001,
            err instanceof Error ? err.message : integrityLockdownMessage(lockdown)
          );
          return;
        }
      }

      const instrument = shouldInstrumentRpc(request.method);
      const fallbackRunId = `run_${crypto.randomBytes(6).toString("hex")}`;
      let started: { spanId: string; runId: string; startedAt: string } | null = null;
      if (instrument) {
        try {
          const runId = runIdFromRpcParams(request.method, params, fallbackRunId);
          const agentId = agentIdFromRpcParams(params, originFor(ws));
          let parentSpanId = runParentSpans.get(runId);
          if (!parentSpanId) {
            const parent = observability.recordSpan({
              runId,
              agentId,
              component: "gateway",
              operation: "run",
              status: "ok",
              attributes: { kind: "run-root" },
            });
            parentSpanId = parent.spanId;
            runParentSpans.set(runId, parentSpanId);
          }
          started = observability.startSpan({
            runId,
            parentSpanId,
            agentId,
            component: componentForRpc(request.method),
            operation: request.method,
            attributes: allowlistRpcAttributes(request.method, params),
          });
        } catch {
          started = null;
        }
      }
      const trace = started
        ? { spanId: started.spanId, status: "ok" as SpanStatus }
        : null;

      const runHandler = () =>
        Promise.resolve()
          .then(() => handler(ws, request.id, params))
          .catch((err: unknown) => {
            const message =
              err instanceof Error ? err.message : "Internal gateway error";
            const code = message.includes("INTEGRITY_LOCKDOWN") ? -32001 : -32603;
            sendError(ws, request.id, code, message);
          })
          .finally(() => {
            if (!started || !trace) return;
            try {
              observability.endSpan(started.spanId, { status: trace.status });
            } catch {
              // Observability writes must never break RPC handling.
            }
          });

      if (trace) {
        void rpcTrace.run(trace, runHandler);
      } else {
        void runHandler();
      }
    });

    ws.on("error", (err) => {
      console.error("[Vanta Prime] WebSocket error:", err.message);
    });

    send(ws, {
      method: "event",
      params: {
        event: "ready",
        version: GATEWAY_VERSION,
        posture:
          enabledCapabilityCount(settings) === 0 ? "default-off" : "custom",
      },
    });
  });

  const close = async (): Promise<void> => {
    if (integrityTimer) {
      clearInterval(integrityTimer);
      integrityTimer = undefined;
    }
    for (const client of clients) {
      try {
        client.close(1001, "Gateway shutting down");
        client.terminate();
      } catch {
        // ignore
      }
    }
    clients.clear();
    for (const state of sessionTurns.values()) {
      for (const controller of state.controllers) {
        if (!controller.signal.aborted) controller.abort();
      }
    }
    sessionTurns.clear();
    for (const controller of activeTurns.values()) {
      if (!controller.signal.aborted) controller.abort();
    }
    activeTurns.clear();
    await botResources.close();
    await persistentDriver?.close();
    workflowRunner?.close();
    await vcsService?.teardownAll();
    await generalSubagents?.close();
    await probeRunner?.close();
    approvals.close();
    approvalStore.close();
    tickets.close();
    scheduler.close();
    agentMessages.close();
    agentStore.close();
    runParentSpans.clear();
    observability.close();
    skills.close();
    await plugins.shutdownAll();
    await subagents.teardownAll();
    bindMediaGenerateHost(undefined);
    memory.close();
    lessonsStore.close();
    registry.close();
    await browserAutomation.close();
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    policy.close();
  };

  return {
    wss,
    host,
    port: actualPort,
    policy,
    getSettings: () => settings,
    getIntegrityStatus: () => currentIntegrityStatus(),
    rpcMethods: Object.keys(handlers),
    close,
  };
}
