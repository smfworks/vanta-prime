import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { flushSync } from "react-dom";
import { GatewayClient } from "./rpcClient.js";
import {
  OnboardingWizard,
  type WizardPreset,
  type WizardProviderEntry,
} from "./OnboardingWizard.js";
import {
  nextWizardProgress,
  readWizardProgress,
  writeWizardProgress,
  type WizardProgress,
  type WizardStep,
  needsProviderOnboarding,
} from "./wizardStorage.js";
import {
  SessionsPanel,
  createSessionId,
  sessionTitle,
  type SessionSearchHit,
  type SessionSummary,
} from "./SessionsPanel.js";
import { persistSessionId, readStoredSessionId } from "./sessionMemory.js";
import { ConnectionSupervisor, type ConnectionSnapshot } from "./connectionState.js";
import { viewById, type NavCounts } from "./consoleNav.js";
import {
  PANEL_LOAD_KEYS,
  PANEL_LOAD_TITLES,
  type PanelLoadKey,
  type PanelLoads,
} from "./panelLoads.js";
import { areaHref, formatRoute, navigate, parseRoute, replaceRoute, useRoute } from "./router.js";
import {
  browserTokenStorage,
  clearLegacyLocalStorageToken,
  clearOperatorToken,
  readOperatorToken,
  stripTokenFromUrl,
  writeOperatorToken,
} from "./tokenStorage.js";
import {
  isConnectionClosed,
  readSavedGatewayAddress,
  isServedByGateway,
  resolveGatewayHttpBase,
  saveGatewayAddress,
  type GatewayConnectionError,
} from "./gateway.js";
import type {
  ApprovalRecord,
  AuditShape,
  CapMeta,
  CapResult,
  CronCreateResult,
  CronShape,
  IngestResult,
  IntegrityLockdownShape,
  IntegrityStatusShape,
  PromptResult,
  RestoreResult,
  SettingsShape,
  SnapshotShape,
  SourceShape,
  SubagentShape,
  TranscriptEntry,
  TriggerResult,
} from "./types.js";
import {
  EMPTY_CHAT,
  chatReducer,
  runningTurn,
  sessionChat,
  type PromptInput,
} from "./chatStore.js";
import { addApproval, closeApproval, pendingApprovals, syncApprovals } from "./approvalQueue.js";
import {
  capabilityHelp,
  matchingPreset,
  modePatch,
  type CapabilityMode,
} from "./capabilityGroups.js";
import {
  LIST_ITEMS,
  createShortcutMatcher,
  isModalOpen,
  isTypingTarget,
  modifierLabel,
  nextListIndex,
  type Command,
  type ShortcutAction,
} from "./commands.js";
import { consoleCommands } from "./consoleCommands.js";
import { useTheme } from "./theme.js";
import { hasVisionProvider, postureLabel } from "./chatFormat.js";
import type { PolicyVerdict } from "./policyTest.js";
import { ChatView } from "./components/chat/ChatView.js";
import { BotPlatformProvider, BotPage } from "./components/bots/BotPlatformProvider.js";
import { AppShell } from "./components/AppShell.js";
import { ApprovalBanner } from "./components/ApprovalBanner.js";
import { ApprovalInbox } from "./components/approvals/ApprovalInbox.js";
import { AuditPanel } from "./components/AuditPanel.js";
import { CapabilitiesPanel } from "./components/CapabilitiesPanel.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { ShortcutHelp } from "./components/ShortcutHelp.js";
import { presetRequest, type PosturePresetView } from "./components/settings/PostureSelector.js";
import { ConnectionGate } from "./components/ConnectionGate.js";
import { ConnectionPanel } from "./components/ConnectionPanel.js";
import { DeskPanel } from "./components/DeskPanel.js";
import { CronPanel } from "./components/CronPanel.js";
import type { AuditSource } from "./components/activity/AuditExplorer.js";
import { NamedItem, restoreRequest } from "./components/activity/confirmations.js";
import type { PipelineActions } from "./components/activity/ImprovementPipeline.js";
import { IntegrityBanner } from "./components/IntegrityBanner.js";
import type { AuditCheck, AuditPage } from "./auditUi.js";
import { RECOVERY_METHODS, restoreBlockedReason } from "./recoveryUi.js";
import { ImproveBanner } from "./components/ImproveBanner.js";
import { ImprovePanel } from "./components/ImprovePanel.js";
import { WorkflowsVcsPanel } from "./components/WorkflowsVcsPanel.js";
import { ProvidersMediaPanel } from "./components/ProvidersMediaPanel.js";
import { ExternalChannelsPanel } from "./components/ExternalChannelsPanel.js";
import { SchedulerHistoryPanel } from "./components/SchedulerHistoryPanel.js";
import { AgentsRoutingPanel, type AgentActions } from "./components/AgentsRoutingPanel.js";
import { SignedIndexPanel, type SignedIndexActions } from "./components/SignedIndexPanel.js";
import { ObservabilityPanel } from "./components/ObservabilityPanel.js";
import { PanelSlot } from "./components/PanelSlot.js";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  ToastRegion,
  useToasts,
  type ConfirmRequest,
} from "./components/primitives.js";
import { PluginPanels } from "./components/PluginPanels.js";
import { SkillsPanel } from "./components/SkillsPanel.js";
import { SnapshotsPanel } from "./components/SnapshotsPanel.js";
import { SourcesPanel } from "./components/SourcesPanel.js";
import {
  defaultNewSkillMarkdown,
  extractSkillName,
  type InvalidSkillShape,
  type SkillDiscoveryShape,
  type SkillSaveShape,
  type SkillValidateShape,
  type SkillViewShape,
} from "./skillsUi.js";
import type { PluginUiPanelContentShape, PluginUiPanelShape } from "./pluginUi.js";
import { SubagentsPanel, isSubagentActive } from "./components/SubagentsPanel.js";
import {
  PersistentRunCard,
  isRunFinished,
  type PersistentRunShape,
} from "./components/PersistentRunCard.js";
import type {
  ImproveCandidateRecord,
  ImproveCandidateView,
  ImproveEvidenceRow,
  ImproveLessonRecord,
  ImprovePromotionRecord,
  ImproveProbeRecord,
} from "./improveUi.js";
import {
  parseWorkflowInputs,
  workflowInputFields,
  type DiscoveredWorkflowShape,
  type WorkflowInputField,
  type WorkflowRunShape,
  type WorkflowValidationShape,
  type WorktreeDiffShape,
  type WorktreeShape,
} from "./workflowsUi.js";
import type {
  ArtifactDetail,
  ArtifactListItem,
  ChannelReceiptView,
  ChannelView,
  ProviderCatalog,
  ProviderHealthShape,
  SchedulerReceiptView,
  SchedulerRunView,
} from "./phase6Ui.js";
import { loadTimeline } from "./phase7Ui.js";
import type {
  AgentMessageView,
  AgentProfileView,
  ImportedSkillView,
  IndexVerificationView,
  RoutingRuleView,
  RunTimelineView,
  TimelineSpanView,
  TrustedIndexKeyView,
  UsageSummaryView,
} from "./phase7Ui.js";

let turnSeq = 1;
const MODIFIER = modifierLabel(navigator.platform);

/** One attempt to open the console. A new object starts a new connection. */
interface ConnectionTarget {
  gateway: string;
  token: string;
}

function resolvedGateway(): string {
  // The UI smoke test injects this port before load so it can bind a free port.
  const injected = (window as typeof window & { __VANTA_GATEWAY_PORT__?: unknown })
    .__VANTA_GATEWAY_PORT__;
  const injectedPort =
    typeof injected === "number" && Number.isInteger(injected) && injected > 0 && injected < 65536
      ? injected
      : null;
  return resolveGatewayHttpBase({
    hostname: window.location.hostname || "127.0.0.1",
    injectedPort,
    servedOrigin: isServedByGateway(document) ? window.location.origin : null,
    configured: import.meta.env.VITE_VANTA_GATEWAY as string | undefined,
    saved: readSavedGatewayAddress(),
  });
}

/** Chat may still be opening, so look for the message box over a few frames. */
function focusComposer(framesLeft = 30): void {
  requestAnimationFrame(() => {
    const box = document.getElementById("chat-message");
    if (box) box.focus();
    else if (framesLeft > 0) focusComposer(framesLeft - 1);
  });
}

/** Applies every request that succeeded, then reports the first failure. */
async function settleAll(tasks: Array<Promise<void>>): Promise<void> {
  const results = await Promise.allSettled(tasks);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

export function App() {
  const route = useRoute();
  const initialWorkspace = useRef(!location.hash || location.hash.startsWith("#token="));
  const { toasts, notify, dismiss } = useToasts();
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [overlay, setOverlay] = useState<"palette" | "help" | null>(null);
  const [theme, setTheme] = useTheme();
  const [gateway, setGateway] = useState(resolvedGateway);
  const [target, setTarget] = useState<ConnectionTarget | null>(() => {
    const token = readOperatorToken({
      ...browserTokenStorage(),
      search: window.location.search,
      onUrlToken: () => stripTokenFromUrl(window),
    });
    return token ? { gateway: resolvedGateway(), token } : null;
  });
  const [connection, setConnection] = useState<ConnectionSnapshot>({
    phase: "idle",
    attempt: 0,
  });
  /** True once a connection has succeeded; the console stays open while reconnecting. */
  const [opened, setOpened] = useState(false);
  const [gateError, setGateError] = useState<GatewayConnectionError | null>(null);
  const [version, setVersion] = useState("");
  const [panelLoads, setPanelLoads] = useState<PanelLoads>({});
  const [meta, setMeta] = useState<CapMeta[]>([]);
  const [settings, setSettings] = useState<SettingsShape | null>(null);
  const [sources, setSources] = useState<SourceShape[]>([]);
  const [jobs, setJobs] = useState<CronShape[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotShape[]>([]);
  const [subagents, setSubagents] = useState<SubagentShape[]>([]);
  /** Pending requests, plus those that closed while the inbox was open. */
  const [approvalItems, setApprovalItems] = useState<ApprovalRecord[]>([]);
  const approvals = useMemo(() => pendingApprovals(approvalItems), [approvalItems]);
  const [responding, setResponding] = useState<ReadonlySet<string>>(new Set());
  /** Checked synchronously, so a double click cannot send two answers. */
  const respondingRef = useRef(new Set<string>());
  const [integrityLockdown, setIntegrityLockdown] = useState<IntegrityLockdownShape>({
    active: false,
    reason: "",
    detectedAt: "",
  });
  const [integrityStatus, setIntegrityStatus] = useState<IntegrityStatusShape | null>(null);
  /** Counts connections, so views with live data know when to catch up. */
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const auditListeners = useRef(new Set<(event: AuditShape) => void>());
  const [chat, dispatchChat] = useReducer(chatReducer, EMPTY_CHAT);
  const [sessionId, setSessionId] = useState<string>(
    () => parseRoute(window.location.hash).sessionId ?? readStoredSessionId()
  );
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionSearch, setSessionSearch] = useState("");
  const [sessionHits, setSessionHits] = useState<SessionSearchHit[]>([]);
  const [sessionSearching, setSessionSearching] = useState(false);

  const [srcTitle, setSrcTitle] = useState("");
  const [srcVersion, setSrcVersion] = useState("1");
  const [srcUri, setSrcUri] = useState("");
  const [srcText, setSrcText] = useState("");
  const [skills, setSkills] = useState<SkillDiscoveryShape["skills"]>([]);
  const [invalidSkills, setInvalidSkills] = useState<InvalidSkillShape[]>([]);
  const [selectedSkillName, setSelectedSkillName] = useState("");
  const [selectedSkillInvalid, setSelectedSkillInvalid] = useState(false);
  const [skillView, setSkillView] = useState<SkillViewShape | null>(null);
  const [skillEditorOpen, setSkillEditorOpen] = useState(false);
  const [skillEditorName, setSkillEditorName] = useState("new-skill");
  const [skillEditorContent, setSkillEditorContent] = useState("");
  const [skillValidation, setSkillValidation] = useState<SkillValidateShape | null>(null);
  const [skillValidating, setSkillValidating] = useState(false);
  const [skillSaving, setSkillSaving] = useState(false);
  const [skillSaveResult, setSkillSaveResult] = useState<SkillSaveShape | null>(null);
  const skillValidateTimer = useRef<number | null>(null);
  const [pluginPanels, setPluginPanels] = useState<PluginUiPanelContentShape[]>([]);
  const [persistentRun, setPersistentRun] = useState<PersistentRunShape | null>(null);
  const [persistOutcome, setPersistOutcome] = useState("");
  const [persistVerification, setPersistVerification] = useState("");
  const [persistConstraints, setPersistConstraints] = useState("");
  const [persistBoundaries, setPersistBoundaries] = useState("");
  const [persistStopWhen, setPersistStopWhen] = useState("");
  const [persistProfile, setPersistProfile] = useState<"local" | "frontier">("local");
  const [persistGate, setPersistGate] = useState("");
  const [persistAllowUnverified, setPersistAllowUnverified] = useState(false);
  const [improveEvidence, setImproveEvidence] = useState<ImproveEvidenceRow[]>([]);
  const [improveLessons, setImproveLessons] = useState<ImproveLessonRecord[]>([]);
  const [improveCandidates, setImproveCandidates] = useState<ImproveCandidateRecord[]>([]);
  const [improvePromotions, setImprovePromotions] = useState<ImprovePromotionRecord[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState<ImproveCandidateView | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<ImproveEvidenceRow | null>(null);
  const [selectedLesson, setSelectedLesson] = useState<ImproveLessonRecord | null>(null);
  const [improveBusy, setImproveBusy] = useState(false);
  const [discoveredWorkflows, setDiscoveredWorkflows] = useState<DiscoveredWorkflowShape[]>([]);
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunShape[]>([]);
  const [worktrees, setWorktrees] = useState<WorktreeShape[]>([]);
  const [selectedWorkflowPath, setSelectedWorkflowPath] = useState("");
  const [selectedWorkflowRunId, setSelectedWorkflowRunId] = useState("");
  const [selectedWorktreeRunId, setSelectedWorktreeRunId] = useState("");
  const [workflowValidation, setWorkflowValidation] = useState<WorkflowValidationShape | null>(
    null
  );
  const [workflowInputsJson, setWorkflowInputsJson] = useState("{}");
  /** Kept apart from validation, because a failed check does not describe the inputs. */
  const [workflowFields, setWorkflowFields] = useState<WorkflowInputField[]>([]);
  const [worktreeDiff, setWorktreeDiff] = useState<WorktreeDiffShape | null>(null);
  const [worktreeError, setWorktreeError] = useState("");
  const [vcsPushNotice, setVcsPushNotice] = useState("");
  const [workflowsBusy, setWorkflowsBusy] = useState(false);
  const [providerCatalog, setProviderCatalog] = useState<ProviderCatalog | null>(null);
  const [providerHealth, setProviderHealth] = useState<ProviderHealthShape[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactListItem[]>([]);
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactDetail | null>(null);
  const [channels, setChannels] = useState<ChannelView[]>([]);
  const [channelReceipts, setChannelReceipts] = useState<ChannelReceiptView[]>([]);
  const [schedulerRuns, setSchedulerRuns] = useState<SchedulerRunView[]>([]);
  const [schedulerReceipts, setSchedulerReceipts] = useState<SchedulerReceiptView[]>([]);
  const [providersBusy, setProvidersBusy] = useState(false);
  const [agentProfiles, setAgentProfiles] = useState<AgentProfileView[]>([]);
  const [routingRules, setRoutingRules] = useState<RoutingRuleView[]>([]);
  const [agentMessages, setAgentMessages] = useState<AgentMessageView[]>([]);
  const [indexKeys, setIndexKeys] = useState<TrustedIndexKeyView[]>([]);
  const [indexVerification, setIndexVerification] = useState<IndexVerificationView | null>(null);
  const [importedSkills, setImportedSkills] = useState<ImportedSkillView[]>([]);
  const [timelineSpans, setTimelineSpans] = useState<TimelineSpanView[]>([]);
  const [usageSummary, setUsageSummary] = useState<UsageSummaryView | null>(null);

  const [cronName, setCronName] = useState("");
  const [cronExpr, setCronExpr] = useState("0 2 * * *");
  const [cronPrompt, setCronPrompt] = useState("");
  const [cronRegulatory, setCronRegulatory] = useState(false);
  const [cronChannel, setCronChannel] = useState("web");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [setupProgress, setSetupProgress] = useState<WizardProgress | null>(readWizardProgress);
  const [wizardAutoChecked, setWizardAutoChecked] = useState(false);
  const [providers, setProviders] = useState<{
    activeId: string;
    entries: WizardProviderEntry[];
  } | null>(null);
  const [presets, setPresets] = useState<WizardPreset[]>([]);

  const clientRef = useRef<GatewayClient | null>(null);
  const supervisorRef = useRef<ConnectionSupervisor | null>(null);
  const sessionIdRef = useRef(sessionId);
  const transcriptRequests = useRef(new Map<string, number>());

  const subscribeAudit = useCallback((listener: (event: AuditShape) => void) => {
    auditListeners.current.add(listener);
    return () => void auditListeners.current.delete(listener);
  }, []);

  function requireClient(): GatewayClient {
    if (!clientRef.current) throw new Error("The gateway is not connected.");
    return clientRef.current;
  }

  function applyIntegrity(status: IntegrityStatusShape): void {
    setIntegrityStatus(status);
    if (status.lockdown) setIntegrityLockdown(status.lockdown);
  }

  async function loadTranscript(wanted: string): Promise<void> {
    const request = (transcriptRequests.current.get(wanted) ?? 0) + 1;
    transcriptRequests.current.set(wanted, request);
    const page = await requireClient().request<{ entries: TranscriptEntry[] }>("sessions.get", {
      sessionId: wanted,
    });
    // A slower, older answer must not replace a newer one.
    if (transcriptRequests.current.get(wanted) !== request) return;
    dispatchChat({ type: "transcript/loaded", sessionId: wanted, entries: page.entries ?? [] });
  }

  /** Each loader owns one data domain, so a failure stays with the panels it feeds. */
  const loaders: Record<PanelLoadKey, () => Promise<void>> = {
    approvals: async () => {
      const res = await requireClient().request<{ approvals: ApprovalRecord[] }>("approval.list");
      setApprovalItems((prev) => syncApprovals(prev, res.approvals));
      for (const approval of res.approvals) {
        dispatchChat({ type: "approval/requested", approval, at: Date.now() });
      }
    },
    integrity: async () => {
      applyIntegrity(await requireClient().request<IntegrityStatusShape>("integrity.status"));
    },
    capabilities: async () => {
      const client = requireClient();
      const [caps, current] = await Promise.all([
        client.request<CapMeta[]>("policy.capabilities"),
        client.request<SettingsShape>("settings.get"),
      ]);
      setMeta(caps);
      setSettings(current);
    },
    onboarding: async () => {
      const client = requireClient();
      const [listed, posture] = await Promise.all([
        client.request<{ activeId: string; entries: WizardProviderEntry[] }>("providers.list"),
        client.request<{ presets: WizardPreset[] }>("policy.posturePresets"),
      ]);
      setProviders(listed);
      setPresets(posture.presets);
    },
    sessions: async () => {
      const res = await requireClient().request<{ sessions: SessionSummary[] }>("sessions.list");
      setSessions(res.sessions);
    },
    transcript: () => loadTranscript(sessionIdRef.current),
    improve: async () => {
      const client = requireClient();
      await settleAll([
        client
          .request<{ evidence: ImproveEvidenceRow[] }>("evidence.list")
          .then((res) => setImproveEvidence(res.evidence ?? [])),
        client
          .request<{ lessons: ImproveLessonRecord[] }>("improve.lessons.list")
          .then((res) => setImproveLessons(res.lessons ?? [])),
        client
          .request<{ candidates: ImproveCandidateRecord[] }>("improve.candidates.list")
          .then((res) => setImproveCandidates(res.candidates ?? [])),
        client
          .request<{ promotions: ImprovePromotionRecord[] }>("improve.promotions.list")
          .then((res) => setImprovePromotions(res.promotions ?? [])),
      ]);
    },
    agents: async () => {
      const client = requireClient();
      await settleAll([
        client
          .request<{ agents: AgentProfileView[] }>("agents.list")
          .then((res) => setAgentProfiles(res.agents ?? [])),
        client
          .request<{ rules: RoutingRuleView[] }>("agents.routes.list")
          .then((res) => setRoutingRules(res.rules ?? [])),
        client
          .request<{ messages: AgentMessageView[] }>("agents.messages.list")
          .then((res) => setAgentMessages(res.messages ?? [])),
        loadTimeline(async (params) => {
          const res = await client.request<{ spans: TimelineSpanView[] }>(
            "observability.timeline.list",
            params
          );
          return res.spans ?? [];
        }).then(setTimelineSpans),
        client.request<UsageSummaryView>("observability.usage.summary").then(setUsageSummary),
      ]);
    },
    snapshots: async () => {
      const res = await requireClient().request<{ snapshots: SnapshotShape[] }>("snapshot.list");
      setSnapshots(res.snapshots);
    },
    schedules: async () => {
      const res = await requireClient().request<{ jobs: CronShape[] }>("cron.list");
      setJobs(res.jobs);
    },
    history: async () => {
      const client = requireClient();
      await settleAll([
        client
          .request<{ runs: SchedulerRunView[] }>("scheduler.history")
          .then((res) => setSchedulerRuns(res.runs ?? [])),
        client
          .request<{ receipts: SchedulerReceiptView[] }>("scheduler.receipts")
          .then((res) => setSchedulerReceipts(res.receipts ?? [])),
      ]);
    },
    workflows: async () => {
      const client = requireClient();
      // Listing worktrees fails while vcs.local is off; the panel explains that itself.
      await client
        .request<{ worktrees: WorktreeShape[] }>("vcs.worktree.list")
        .then((res) => {
          setWorktrees(res.worktrees ?? []);
          setWorktreeError("");
        })
        .catch((err: unknown) => {
          setWorktrees([]);
          setWorktreeError(
            err instanceof Error
              ? err.message
              : "Unable to list worktrees. Enable vcs.local to inspect isolated run worktrees."
          );
        });
      await settleAll([
        client
          .request<{ workflows: DiscoveredWorkflowShape[] }>("workflows.discover")
          .then((res) => setDiscoveredWorkflows(res.workflows ?? [])),
        client
          .request<{ runs: WorkflowRunShape[] }>("workflows.listRuns")
          .then((res) => setWorkflowRuns(res.runs ?? [])),
      ]);
    },
    persistent: async () => {
      const wanted = sessionIdRef.current;
      const run = await requireClient()
        .request<PersistentRunShape>("persistent.status", { sessionId: wanted })
        .catch((err: unknown) => {
          if (isConnectionClosed(err)) throw err;
          // The gateway answers with an error when the session has no run.
          return null;
        });
      if (sessionIdRef.current === wanted) setPersistentRun(run?.runId ? run : null);
    },
    subagents: async () => {
      const res = await requireClient().request<{ subagents: SubagentShape[] }>("subagent.list");
      setSubagents(res.subagents);
    },
    sources: async () => {
      const res = await requireClient().request<{ sources: SourceShape[] }>("sources.list");
      setSources(res.sources);
    },
    skills: async () => {
      const res = await requireClient().request<SkillDiscoveryShape>("skills.list");
      setSkills(res.skills ?? []);
      setInvalidSkills(res.invalidSkills ?? []);
    },
    indexes: async () => {
      const client = requireClient();
      await settleAll([
        client
          .request<{
            keys: TrustedIndexKeyView[];
            lastVerification: IndexVerificationView | null;
          }>("index.keys.list")
          .then((res) => {
            setIndexKeys(res.keys ?? []);
            setIndexVerification(res.lastVerification ?? null);
          }),
        client
          .request<{ skills: ImportedSkillView[] }>("skills.imported")
          .then((res) => setImportedSkills(res.skills ?? [])),
      ]);
    },
    plugins: async () => {
      const client = requireClient();
      const listed = await client.request<{ panels: PluginUiPanelShape[] }>("plugins.ui.list");
      // Panels that fail confinement checks are left out.
      const fetched = await Promise.allSettled(
        (listed.panels ?? []).map((panel) =>
          client.request<{ panel: PluginUiPanelContentShape }>("plugins.ui.get", {
            pluginId: panel.pluginId,
            panelId: panel.id,
          })
        )
      );
      setPluginPanels(
        fetched.flatMap((result) =>
          result.status === "fulfilled" && result.value?.panel ? [result.value.panel] : []
        )
      );
    },
    providers: async () => {
      const client = requireClient();
      const [listed, roles, artifactPage] = await Promise.all([
        client.request<ProviderCatalog>("providers.list"),
        client.request<{ roles: ProviderCatalog["roles"] }>("providers.roles"),
        client.request<{ artifacts: ArtifactListItem[] }>("artifacts.list"),
      ]);
      setProviderCatalog({ ...listed, roles: roles.roles });
      setArtifacts(artifactPage.artifacts ?? []);
    },
    channels: async () => {
      const client = requireClient();
      await settleAll([
        client
          .request<{ channels: ChannelView[] }>("channels.list")
          .then((res) => setChannels(res.channels ?? [])),
        client
          .request<{ receipts: ChannelReceiptView[] }>("channels.receipts")
          .then((res) => setChannelReceipts(res.receipts ?? [])),
      ]);
    },
  };

  async function load(key: PanelLoadKey): Promise<void> {
    try {
      await loaders[key]();
      setPanelLoads((prev) => ({ ...prev, [key]: { loaded: true } }));
    } catch (err: unknown) {
      // A dropped connection has its own banner, and reconnecting reloads everything.
      if (isConnectionClosed(err) || !clientRef.current) return;
      setPanelLoads((prev) => ({
        ...prev,
        [key]: {
          loaded: prev[key]?.loaded ?? false,
          error: err instanceof Error ? err.message : "The gateway did not say why.",
        },
      }));
    }
  }

  async function loadVersion(): Promise<void> {
    try {
      const res = await requireClient().request<{ version?: string }>("system.status");
      setVersion(res.version ? `v${res.version}` : "");
    } catch {
      setVersion("");
    }
  }

  const refreshSessions = () => load("sessions");
  const refreshSkills = () => load("skills");
  const refreshSnapshots = () => load("snapshots");
  const refreshSubagents = () => load("subagents");
  const refreshImprove = () => load("improve");
  const refreshWorkflowsVcs = () => load("workflows");

  function activateSession(nextSessionId: string): void {
    sessionIdRef.current = nextSessionId;
    setSessionId(nextSessionId);
    persistSessionId(nextSessionId);
    setPersistentRun(null);
    void load("transcript");
    void load("persistent");
  }

  function openSession(nextSessionId: string): void {
    // Switch now: the hash event arrives later, and typing must not reach the old session.
    if (nextSessionId !== sessionIdRef.current) activateSession(nextSessionId);
    navigate(formatRoute({ area: "chat", view: "conversation", sessionId: nextSessionId }));
  }

  // The URL names the active conversation, so reload, back and forward all work.
  useEffect(() => {
    if (route.workspace || route.area !== "chat") return;
    if (!route.sessionId) {
      replaceRoute(
        formatRoute({ area: "chat", view: "conversation", sessionId: sessionIdRef.current })
      );
    } else if (route.sessionId !== sessionIdRef.current) {
      activateSession(route.sessionId);
    }
  }, [route.workspace, route.area, route.sessionId]);

  useEffect(() => {
    const label = viewById(route.area, route.view)?.label;
    const title =
      route.workspace?.kind === "fleet"
        ? "Fleet"
        : route.workspace?.kind === "bot"
          ? route.workspace.botId + " · " + (route.studio?"Bot Studio":route.workspace.tab)
          : route.area === "chat"
            ? "Chat"
            : label;
    document.title = `${title} · Vanta Prime`;
    // A link to one capability scrolls to that control instead.
    if (!route.capability) window.scrollTo(0, 0);
    // Closed requests only stay while the operator is looking at the inbox.
    setApprovalItems((prev) => {
      const pending = pendingApprovals(prev);
      return pending.length === prev.length ? prev : pending;
    });
  }, [
    route.area,
    route.view,
    route.workspace?.kind,
    route.workspace?.kind === "bot" ? route.workspace.botId + route.workspace.tab : "",
  ]);

  // A turn started elsewhere has no response to wait for, so watch its transcript.
  const activeTurn = runningTurn(sessionChat(chat, sessionId));
  const watching = connection.phase === "online" && activeTurn !== undefined && !activeTurn.local;
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => {
      // A failed poll is retried by the next one.
      loadTranscript(sessionId).catch(() => undefined);
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [watching, sessionId]);

  function returnToGate(error: GatewayConnectionError | null): void {
    setOpened(false);
    setGateError(error);
    setPanelLoads({});
    setWizardOpen(false);
    setConfirmRequest(null);
    setOverlay(null);
    setWizardAutoChecked(false);
    // The next connection may be a different gateway, so carry nothing over.
    setVersion("");
    setSettings(null);
    setMeta([]);
    setApprovalItems([]);
    setIntegrityLockdown({ active: false, reason: "", detectedAt: "" });
    setIntegrityStatus(null);
    setSources([]);
    setJobs([]);
    setSessions([]);
    dispatchChat({ type: "reset" });
  }

  useEffect(() => {
    if (!target) return;
    const client = new GatewayClient(target.gateway, target.token);
    clientRef.current = client;
    const supervisor = new ConnectionSupervisor({
      connect: () => client.connect(),
      onChange: (next) => {
        setConnection(next);
        if (next.phase !== "offline") return;
        if (next.error?.kind === "unauthorized") clearOperatorToken(browserTokenStorage());
        returnToGate(next.error ?? null);
      },
      onOnline: () => {
        const storage = browserTokenStorage();
        writeOperatorToken(storage.session, target.token);
        clearLegacyLocalStorageToken(storage.local);
        saveGatewayAddress(target.gateway);
        persistSessionId(sessionIdRef.current);
        setGateError(null);
        setOpened(true);
        setConnectionEpoch((count) => count + 1);
        void loadVersion();
        for (const key of PANEL_LOAD_KEYS) void load(key);
      },
    });
    supervisorRef.current = supervisor;
    client.onClose(() => supervisor.handleClose());

    client.onEvent((event, params) => {
      if (event === "settingsChanged" && params.settings) {
        setSettings(params.settings as SettingsShape);
        void load("onboarding");
      }
      if (event === "sourcesChanged" && Array.isArray(params.sources)) {
        setSources(params.sources as SourceShape[]);
      }
      if (event === "cronChanged" && Array.isArray(params.jobs)) {
        setJobs(params.jobs as CronShape[]);
      }
      if (event === "cron.delivery") {
        notify("success", `Scheduled delivery to ${String(params.channel ?? "the console")}.`);
      }
      if (event === "approval.requested" && params.approval) {
        const next = params.approval as ApprovalRecord;
        setApprovalItems((prev) => addApproval(prev, next));
        dispatchChat({ type: "approval/requested", approval: next, at: Date.now() });
      }
      if (event === "approval.resolved" && typeof params.approvalId === "string") {
        const { approvalId } = params;
        const status = String(params.status ?? (params.approved === true ? "approved" : "denied"));
        setApprovalItems((prev) => closeApproval(prev, approvalId, status));
        dispatchChat({ type: "approval/resolved", approvalId, status, at: Date.now() });
      }
      if (event === "skillsChanged") {
        if (Array.isArray(params.skills)) {
          setSkills(params.skills as SkillDiscoveryShape["skills"]);
        }
        if (Array.isArray(params.invalidSkills)) {
          setInvalidSkills(params.invalidSkills as InvalidSkillShape[]);
        }
      }
      if (event === "audit.appended" && params.entry) {
        for (const listener of auditListeners.current) listener(params.entry as AuditShape);
      }
      if (event === "snapshot.taken" && params.snapshot) {
        const next = params.snapshot as SnapshotShape;
        setSnapshots((prev) => [next, ...prev.filter((item) => item.id !== next.id)]);
        dispatchChat({
          type: "file/changed",
          sessionId: next.sessionId,
          change: { snapshotId: next.id, path: next.path, toolName: next.toolName },
        });
      }
      if (event === "snapshot.restored") {
        void refreshSnapshots();
      }
      if (
        event === "subagent.spawned" ||
        event === "subagent.completed" ||
        event === "subagent.killed" ||
        event === "subagent.updated"
      ) {
        const next = params.subagent as SubagentShape | undefined;
        if (next?.id) {
          setSubagents((prev) => [next, ...prev.filter((item) => item.id !== next.id)]);
        }
      }
      if (event === "integrity.lockdown") {
        // The event names the cause; the status adds which checks failed.
        void load("integrity");
        const next = (params.lockdown ?? params) as IntegrityLockdownShape;
        if (next && typeof next === "object") {
          setIntegrityLockdown({
            active: next.active !== false,
            reason: typeof next.reason === "string" ? next.reason : "Integrity verification failed",
            detectedAt:
              typeof next.detectedAt === "string" ? next.detectedAt : new Date().toISOString(),
            auditBrokenAtId:
              typeof next.auditBrokenAtId === "number" ? next.auditBrokenAtId : undefined,
            badSourceIds: Array.isArray(next.badSourceIds)
              ? next.badSourceIds.filter((item): item is string => typeof item === "string")
              : undefined,
          });
        }
      }
      const eventSession = typeof params.sessionId === "string" ? params.sessionId : "";
      if (event === "agent.delta" && typeof params.delta === "string") {
        dispatchChat({
          type: "delta",
          sessionId: eventSession,
          delta: params.delta,
          at: Date.now(),
        });
      }
      if (event === "agent.tool") {
        dispatchChat({
          type: "tool",
          sessionId: eventSession,
          phase: String(params.phase ?? ""),
          callId: String(params.toolCallId ?? ""),
          toolName: String(params.toolName ?? "tool"),
          args:
            params.args && typeof params.args === "object" && !Array.isArray(params.args)
              ? (params.args as Record<string, unknown>)
              : undefined,
          result: typeof params.result === "string" ? params.result : undefined,
          error: typeof params.error === "string" ? params.error : undefined,
          at: Date.now(),
        });
      }
      if (
        event === "improve.candidate.updated" ||
        event === "improve.promotion.updated" ||
        event === "improve.probe.updated"
      ) {
        void load("improve");
      }
      if (event === "persistent.updated" && params.run) {
        const next = params.run as PersistentRunShape;
        if (!next.sessionId || next.sessionId === sessionIdRef.current) {
          setPersistentRun(next);
        }
      }
      if (event === "agent.cancelled") {
        dispatchChat({ type: "turn/cancelled", sessionId: eventSession, at: Date.now() });
      }
      if (event === "agent.verdict") {
        dispatchChat({
          type: "verdict",
          sessionId: eventSession,
          verdict: {
            proposalId: typeof params.proposalId === "string" ? params.proposalId : undefined,
            parentProposalId:
              typeof params.parentProposalId === "string" ? params.parentProposalId : undefined,
            toolName: String(params.toolName ?? "tool"),
            status: String(params.status ?? ""),
            reasons: Array.isArray(params.reasons)
              ? params.reasons.filter((item): item is string => typeof item === "string")
              : [],
          },
        });
      }
    });

    void supervisor.start();

    return () => {
      supervisor.stop();
      client.close();
      if (clientRef.current === client) clientRef.current = null;
      if (supervisorRef.current === supervisor) supervisorRef.current = null;
    };
  }, [target]);

  function signOut(): void {
    clearOperatorToken(browserTokenStorage());
    setTarget(null);
    setConnection({ phase: "idle", attempt: 0 });
    returnToGate(null);
  }

  useEffect(() => {
    if (connection.phase !== "online" || !settings || wizardAutoChecked) return;
    setWizardAutoChecked(true);
    if (!setupProgress && needsProviderOnboarding(settings)) {
      setWizardOpen(true);
    }
  }, [connection.phase, settings, wizardAutoChecked]);

  function recordSetup(completed: boolean, step: WizardStep): WizardProgress {
    const next = nextWizardProgress(setupProgress, completed, step);
    writeWizardProgress(next);
    setSetupProgress(next);
    return next;
  }

  function closeWizard(completed: boolean, step: WizardStep): void {
    setWizardOpen(false);
    if (recordSetup(completed, step).status === "skipped") {
      notify("success", "Setup skipped for now. Resume it any time in Settings, under Connection.");
    }
    void load("onboarding");
  }

  /** Fills in the prompt but leaves sending to the operator. */
  function startFirstTask(text: string): void {
    closeWizard(true, 4);
    const id = sessionIdRef.current;
    const current = sessionChat(chat, id);
    const unused =
      current.savedCount === 0 &&
      current.turns.length === 0 &&
      !current.draft.text &&
      current.draft.images.length === 0;
    const next = unused ? id : createSessionId();
    openSession(next);
    dispatchChat({ type: "draft/changed", sessionId: next, patch: { text } });
    focusComposer();
  }

  async function checkProviderHealth(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    setProvidersBusy(true);
    try {
      const health = await client.request<{ results: ProviderHealthShape[] }>("providers.health");
      setProviderHealth(health.results ?? []);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Provider health check failed");
    } finally {
      setProvidersBusy(false);
    }
  }

  async function inspectArtifact(artifactId: string): Promise<void> {
    try {
      const detail = await clientRef.current?.request<ArtifactDetail>("artifacts.get", {
        artifactId,
      });
      if (detail) setSelectedArtifact(detail);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to load artifact provenance");
    }
  }

  async function killSubagent(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        killed: boolean;
        record?: SubagentShape;
      }>("subagent.kill", { subagentId: id, reason: "operator kill switch" });
      if (res?.record) {
        setSubagents((prev) => [res.record!, ...prev.filter((item) => item.id !== res.record!.id)]);
      } else {
        await refreshSubagents();
      }
      notify("success", `Stopping subagent ${id}.`);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Subagent kill failed");
    }
  }

  function confirmKillSubagent(id: string): void {
    const child = subagents.find((item) => item.id === id);
    setConfirmRequest({
      title: "Stop this subagent?",
      body: `${child?.name ?? id} stops immediately. Unfinished work is lost and it cannot be resumed.`,
      confirmLabel: "Stop subagent",
      onConfirm: () => void killSubagent(id),
    });
  }

  function confirmKillAllSubagents(): void {
    setConfirmRequest({
      title: "Stop all subagents?",
      body: "Every running and queued subagent stops immediately. Unfinished work is lost.",
      confirmLabel: "Stop all",
      onConfirm: () => void killAllSubagents(),
    });
  }

  async function killAllSubagents(): Promise<void> {
    try {
      await clientRef.current?.request("subagent.killAll", {
        reason: "operator kill switch",
      });
      await refreshSubagents();
      notify("success", "Stopping all active subagents.");
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Subagent kill-all failed");
    }
  }

  async function loadSkillView(name: string, layer?: string, invalid = false): Promise<void> {
    try {
      const view = await clientRef.current?.request<SkillViewShape>("skills.get", {
        name,
        ...(layer ? { layer } : {}),
      });
      if (!view) return;
      setSkillView(view);
      setSelectedSkillName(view.name);
      setSelectedSkillInvalid(invalid || view.invalid);
      setSkillEditorOpen(false);
      setSkillSaveResult(null);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to load skill");
    }
  }

  function scheduleSkillValidation(name: string, content: string): void {
    if (skillValidateTimer.current !== null) {
      window.clearTimeout(skillValidateTimer.current);
    }
    setSkillValidating(true);
    skillValidateTimer.current = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await clientRef.current?.request<SkillValidateShape>("skills.validate", {
            name,
            content,
          });
          setSkillValidation(result ?? null);
        } catch (err: unknown) {
          setSkillValidation({
            ok: false,
            name,
            errors: [err instanceof Error ? err.message : "Validation failed"],
          });
        } finally {
          setSkillValidating(false);
        }
      })();
    }, 250);
  }

  function openNewSkill(): void {
    const draft = defaultNewSkillMarkdown("new-skill");
    setSkillEditorOpen(true);
    setSkillEditorName("new-skill");
    setSkillEditorContent(draft);
    setSkillSaveResult(null);
    setSelectedSkillName("");
    setSelectedSkillInvalid(false);
    scheduleSkillValidation("new-skill", draft);
  }

  function openSkillEditor(): void {
    if (!skillView) return;
    setSkillEditorOpen(true);
    setSkillEditorName(skillView.name);
    setSkillEditorContent(skillView.raw);
    setSkillSaveResult(null);
    scheduleSkillValidation(skillView.name, skillView.raw);
  }

  async function saveSkillDraft(event: FormEvent): Promise<void> {
    event.preventDefault();
    const name = skillEditorName.trim() || extractSkillName(skillEditorContent);
    if (!name || !skillEditorContent.trim()) return;
    setSkillSaving(true);
    setSkillSaveResult(null);
    try {
      const result = await clientRef.current?.request<SkillSaveShape>("skills.save", {
        name,
        content: skillEditorContent,
      });
      if (!result) return;
      setSkillSaveResult(result);
      if (result.saved) {
        notify("success", `Saved skill ${name}.`);
        await refreshSkills();
        await refreshSnapshots();
        try {
          const view = await clientRef.current?.request<SkillViewShape>("skills.get", {
            name,
          });
          if (view) {
            setSkillView(view);
            setSelectedSkillName(view.name);
            setSelectedSkillInvalid(false);
          }
        } catch {
          // keep the editor open even if reload fails
        }
        setSkillSaveResult(result);
      } else {
        notify(
          "error",
          `Skill save blocked: ${result.code ?? "DENIED"} — ${result.blockedReason ?? "policy or validation refused the write"}`
        );
      }
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : "Skill save failed";
      setSkillSaveResult({ saved: false, blockedReason: reason });
      notify("error", reason);
    } finally {
      setSkillSaving(false);
    }
  }

  function confirmRestoreSnapshot(snapshotId: string): void {
    const snapshot = snapshots.find((item) => item.id === snapshotId);
    if (!snapshot) return;
    setConfirmRequest(restoreRequest(snapshot, () => void restoreSnapshot(snapshotId)));
  }

  async function recheckIntegrity(): Promise<void> {
    try {
      applyIntegrity(await requireClient().request<IntegrityStatusShape>(RECOVERY_METHODS.recheck));
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "The integrity check could not run");
    }
  }

  async function checkIntegrityNow(): Promise<void> {
    try {
      const status = await requireClient().request<IntegrityStatusShape>(RECOVERY_METHODS.recheck);
      applyIntegrity(status);
      if (status.lockdown?.active) {
        notify("error", "Integrity lockdown is active. The banner at the top explains what to do.");
      } else {
        notify("success", "Integrity check passed.");
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "The integrity check could not run");
    }
  }

  async function restoreSnapshot(snapshotId: string): Promise<void> {
    try {
      const result = await clientRef.current?.request<RestoreResult>(RECOVERY_METHODS.restore, {
        snapshotId,
      });
      if (!result) return;
      if (result.restored) {
        notify("success", `Restored ${result.path ?? snapshotId}.`);
      } else {
        notify(
          "error",
          `Restore refused: ${result.code ?? "ROLLBACK_REFUSED"} — ${result.reason ?? "integrity check failed"}`
        );
      }
      await refreshSnapshots();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Snapshot restore failed");
    }
  }

  async function setCapability(key: string, mode: CapabilityMode): Promise<void> {
    try {
      const res = await requireClient().request<CapResult>("settings.setCapability", {
        key,
        ...modePatch(mode),
      });
      if (res.settings) setSettings(res.settings);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Capability update failed");
    }
  }

  function changeCapability(cap: CapMeta, mode: CapabilityMode): void {
    if (mode !== "allow" || cap.risk !== "high") {
      void setCapability(cap.key, mode);
      return;
    }
    const { summary, example } = capabilityHelp(cap);
    setConfirmRequest({
      title: `Allow “${cap.label}” without asking?`,
      body: `${summary} With Allow, this happens without asking you${
        example ? `: for example, it could ${example}` : ""
      }.`,
      details: (
        <p className="text-vp-muted">
          This is a high-risk permission. It applies to every conversation until you change it, and
          actions already taken may not be reversible. Choose “Ask me” to review each action first.
        </p>
      ),
      confirmLabel: "Allow without asking",
      onConfirm: () => void setCapability(cap.key, mode),
    });
  }

  async function updateSettings(
    patch: Record<string, unknown>,
    done: string,
    failed: string
  ): Promise<void> {
    try {
      setSettings(await requireClient().request<SettingsShape>("settings.update", patch));
      notify("success", done);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : failed);
    }
  }

  function confirmRegulatory(): void {
    if (!settings) return;
    const enabled = !settings.regulatory.enabled;
    const apply = (): void =>
      void updateSettings(
        { regulatory: { enabled } },
        `Regulatory Mode is ${enabled ? "on: validated sources only" : "off"}.`,
        "Regulatory Mode could not be changed"
      );
    if (!enabled) {
      setConfirmRequest({
        title: "Turn off Regulatory Mode?",
        body: "Answers will no longer be limited to validated sources, and citations will not be checked. Paused persistent runs stay paused until you resume them.",
        confirmLabel: "Turn off",
        onConfirm: apply,
      });
      return;
    }
    setConfirmRequest({
      title: "Turn on Regulatory Mode?",
      body: "Answers may only use sources you validated, and every claim must cite one. An answer that fails the check is withheld.",
      details: (
        <ul className="list-disc space-y-1.5 pl-5 text-vp-muted">
          <li>
            <strong className="text-vp-text">Every persistent run pauses.</strong> Runs cannot
            continue while the mode is on, and you resume them yourself after turning it off.
          </li>
          {panelLoads.sources?.loaded && sources.length === 0 ? (
            <li>You have no validated sources yet, so answers are withheld until you add one.</li>
          ) : null}
        </ul>
      ),
      confirmLabel: "Turn on",
      tone: "primary",
      onConfirm: apply,
    });
  }

  async function sendPrompt(turnSession: string, input: PromptInput): Promise<void> {
    const turnId = `turn-${turnSeq++}`;
    const isCurrent = (): boolean => sessionIdRef.current === turnSession;
    const reload = (): Promise<void> =>
      isCurrent() ? load("transcript") : loadTranscript(turnSession).catch(() => undefined);
    dispatchChat({
      type: "turn/started",
      sessionId: turnSession,
      turnId,
      input: { text: input.text, images: input.images, agentId: input.agentId },
      at: Date.now(),
    });
    try {
      const result = await requireClient().request<PromptResult>("agent.prompt", {
        sessionId: turnSession,
        prompt: input.text,
        ...(input.images.length > 0
          ? { images: input.images.map((image) => ({ dataUri: image.dataUri })) }
          : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
      });
      dispatchChat({
        type: "turn/settled",
        sessionId: turnSession,
        turnId,
        result,
        at: Date.now(),
      });
      if (result.stopReason === "provider_error" && !isCurrent()) {
        notify("error", `A message in another session was not completed: ${result.output}`);
      }
    } catch (err: unknown) {
      const connectionLost = isConnectionClosed(err);
      const detail = err instanceof Error ? err.message : "The gateway did not say why.";
      const message = connectionLost
        ? "The connection closed before the reply arrived. The gateway may already have this message, so check the conversation before sending again."
        : detail.includes("PROVIDER_VISION_UNAVAILABLE")
          ? "No vision provider is configured, so the image could not be read. Remove it or set up a vision provider in Settings."
          : `Message not completed: ${detail}`;
      dispatchChat({
        type: "turn/failed",
        sessionId: turnSession,
        turnId,
        message,
        connectionLost,
        at: Date.now(),
      });
      // The conversation explains its own failures. Elsewhere, a toast has to.
      if (connectionLost || !isCurrent() || parseRoute(window.location.hash).area !== "chat") {
        notify("error", message);
      }
      if (connectionLost) return;
    }
    // The gateway may have saved part of the turn even when it failed.
    await reload();
    await refreshSessions();
  }

  async function startPersistentRun(event: FormEvent): Promise<void> {
    event.preventDefault();
    try {
      const gates = persistGate.trim()
        ? [{ id: "gate-1", command: persistGate.trim(), timeoutMs: 15_000 }]
        : [];
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.start", {
        sessionId,
        origin: "operator_console",
        profile: persistProfile,
        allowUnverifiedCompletion: persistAllowUnverified,
        contract: {
          outcome: persistOutcome,
          verification: persistVerification,
          constraints: persistConstraints,
          boundaries: persistBoundaries,
          stopWhen: persistStopWhen,
        },
        gates,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Persistent start failed");
    }
  }

  async function pausePersistentRun(): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.pause", {
        sessionId,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Persistent pause failed");
    }
  }

  async function resumePersistentRun(): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.resume", {
        sessionId,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Persistent resume failed");
    }
  }

  async function stopPersistentRun(): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.stop", {
        sessionId,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Persistent stop failed");
    }
  }

  function confirmStopPersistentRun(): void {
    setConfirmRequest({
      title: "Stop this persistent run?",
      body: "It ends now and cannot be resumed. Files it already changed stay as they are. To continue later, pause it instead.",
      confirmLabel: "Stop run",
      onConfirm: () => void stopPersistentRun(),
    });
  }

  function confirmRollbackPersistentRun(round: number): void {
    setConfirmRequest({
      title: `Restore the checkpoint from round ${round}?`,
      body: "Workspace files go back to how they were at that checkpoint. Later changes to them are replaced. If the run is active, it pauses first.",
      confirmLabel: "Restore checkpoint",
      onConfirm: () => void rollbackPersistentRun(round),
    });
  }

  async function rollbackPersistentRun(round: number): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.rollback", {
        sessionId,
        round,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Persistent rollback failed");
    }
  }

  async function stopTurn(turnSession: string): Promise<void> {
    dispatchChat({ type: "turn/stopping", sessionId: turnSession, stopping: true });
    try {
      const res = await requireClient().request<{ cancelled: boolean }>("agent.cancel", {
        sessionId: turnSession,
      });
      if (res.cancelled) return;
      notify("success", "That turn had already ended.");
      await loadTranscript(turnSession);
      dispatchChat({ type: "turn/cancelled", sessionId: turnSession, at: Date.now() });
    } catch (err: unknown) {
      dispatchChat({ type: "turn/stopping", sessionId: turnSession, stopping: false });
      notify("error", err instanceof Error ? err.message : "Cancel failed");
    }
  }

  async function ingestSource(e: FormEvent): Promise<void> {
    e.preventDefault();
    try {
      const res = await clientRef.current?.request<IngestResult>("sources.ingest", {
        title: srcTitle,
        text: srcText,
        uri: srcUri || undefined,
        version: srcVersion || undefined,
      });
      if (res) {
        setSources(res.sources);
        notify(
          "success",
          `Added ${res.source.id} "${res.source.title}" (${res.chunkCount} chunks, sha256 ${res.source.sha256.slice(0, 12)}…).`
        );
        setSrcTitle("");
        setSrcText("");
        setSrcUri("");
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Source ingest failed");
    }
  }

  function confirmRemoveSource(id: string): void {
    const title = sources.find((item) => item.id === id)?.title ?? id;
    setConfirmRequest({
      title: "Remove this source?",
      body: `"${title}" can no longer be cited. To use it again, you must ingest it again.`,
      confirmLabel: "Remove",
      onConfirm: () => void removeSource(id),
    });
  }

  async function removeSource(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<{ sources: SourceShape[] }>("sources.remove", {
        id,
      });
      if (res) {
        setSources(res.sources);
        notify("success", "Source removed.");
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Source removal failed");
    }
  }

  async function createCron(e: FormEvent): Promise<void> {
    e.preventDefault();
    try {
      const res = await clientRef.current?.request<CronCreateResult>("cron.create", {
        name: cronName,
        cronExpr,
        prompt: cronPrompt,
        regulatoryMode: cronRegulatory,
        targetChannel: cronChannel,
      });
      if (res?.created) {
        notify("success", `Schedule "${cronName}" created (${cronExpr}).`);
        setCronName("");
        setCronPrompt("");
        const list = await clientRef.current?.request<{ jobs: CronShape[] }>("cron.list");
        if (list) setJobs(list.jobs);
      } else {
        notify("error", res?.blockedReason ?? "Cron job was not created");
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Cron creation failed");
    }
  }

  async function triggerCron(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<TriggerResult>("cron.trigger", { id });
      if (res) {
        const name = jobs.find((job) => job.id === id)?.name ?? id;
        if (res.delivered) {
          notify("success", `Ran and delivered "${name}".${res.output ? `\n${res.output}` : ""}`);
        } else {
          notify(
            "error",
            `"${name}" ${res.executed ? "ran but was not delivered" : "did not run"}${res.blockedReason ? `: ${res.blockedReason}` : ""}.`
          );
        }
        void load("history");
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Cron trigger failed");
    }
  }

  function confirmDeleteCron(id: string): void {
    const name = jobs.find((item) => item.id === id)?.name ?? id;
    setConfirmRequest({
      title: "Delete this schedule?",
      body: `"${name}" stops running and is removed. This cannot be undone.`,
      confirmLabel: "Delete",
      onConfirm: () => void deleteCron(id),
    });
  }

  async function deleteCron(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        deleted: boolean;
        blockedReason?: string;
        jobs: CronShape[];
      }>("cron.delete", { id });
      if (res) {
        setJobs(res.jobs);
        if (res.deleted) notify("success", "Schedule deleted.");
        else if (res.blockedReason) {
          notify("error", `Schedule delete blocked: ${res.blockedReason}`);
        }
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Cron delete failed");
    }
  }

  async function setCronEnabled(id: string, enabled: boolean): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        updated: boolean;
        blockedReason?: string;
        jobs: CronShape[];
      }>("cron.setEnabled", { id, enabled });
      if (res) {
        setJobs(res.jobs);
        if (!res.updated && res.blockedReason) {
          notify("error", `Schedule update blocked: ${res.blockedReason}`);
        }
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Cron update failed");
    }
  }

  async function respondApproval(id: string, approved: boolean): Promise<void> {
    if (respondingRef.current.has(id)) return;
    respondingRef.current.add(id);
    setResponding(new Set(respondingRef.current));
    try {
      const res = await requireClient().request<{
        resolved: boolean;
        approval: ApprovalRecord;
      }>("approval.respond", { id, approved });
      setApprovalItems((prev) => closeApproval(prev, id, res.approval.status ?? "closed"));
      notify("success", approved ? "Approved once." : "Denied. Nothing ran.");
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Your answer could not be sent");
      // The request may have expired or been answered elsewhere, so ask the gateway.
      void load("approvals");
    } finally {
      respondingRef.current.delete(id);
      setResponding(new Set(respondingRef.current));
    }
  }

  async function inspectImproveCandidate(candidateId: string): Promise<void> {
    try {
      const view = await clientRef.current?.request<ImproveCandidateView>(
        "improve.candidates.get",
        { candidateId }
      );
      if (view) {
        setSelectedCandidate(view);
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to load candidate");
    }
  }

  async function inspectImproveEvidence(evidenceId: string): Promise<void> {
    try {
      const row = await clientRef.current?.request<ImproveEvidenceRow>("evidence.get", {
        evidenceId,
      });
      if (row) setSelectedEvidence(row);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to load evidence bundle");
    }
  }

  async function inspectImproveLesson(lessonId: string): Promise<void> {
    try {
      const result = await clientRef.current?.request<{ lesson: ImproveLessonRecord }>(
        "improve.lessons.get",
        { lessonId }
      );
      if (result?.lesson) setSelectedLesson(result.lesson);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to load lesson");
    }
  }

  /** Runs one improvement step. The lists reload even on failure, since a step may half succeed. */
  async function improveStep(run: () => Promise<string>, fallback: string): Promise<void> {
    setImproveBusy(true);
    try {
      notify("success", await run());
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : fallback);
    } finally {
      await refreshImprove();
      setImproveBusy(false);
    }
  }

  const improveActions: PipelineActions = {
    onProbe: (candidateId) =>
      void improveStep(async () => {
        const { candidate, probe } = await requireClient().request<{
          candidate: ImproveCandidateRecord;
          probe: ImproveProbeRecord;
        }>("improve.candidates.probe", { candidateId });
        if (candidate.status !== "probed") {
          throw new Error(
            `The probe ended as "${probe.status}" with ${probe.regressions} regression(s), so the proposal was rejected. No files were changed.`
          );
        }
        return "The probe passed. The change is ready for your approval.";
      }, "The probe could not run"),
    onApprove: (candidateId) => {
      const path = improveCandidates.find((item) => item.candidateId === candidateId)?.targetPath;
      setConfirmRequest({
        title: "Approve this improvement?",
        body: `${path ?? "The target file"} changes now, and the improvement starts its shadow trial. You can roll it back at any time.`,
        details: <NamedItem label="Candidate" id={candidateId} />,
        confirmLabel: "Approve",
        tone: "primary",
        onConfirm: () =>
          void improveStep(async () => {
            await requireClient().request("improve.promotions.promote", {
              candidateId,
              approvedBy: "operator",
            });
            return "Approved. The improvement is now in shadow.";
          }, "The approval failed"),
      });
    },
    onReject: (candidateId) => {
      const path = improveCandidates.find((item) => item.candidateId === candidateId)?.targetPath;
      setConfirmRequest({
        title: "Reject this improvement?",
        body: `The proposed change to ${path ?? "its target"} is closed for good. No files change.`,
        details: <NamedItem label="Candidate" id={candidateId} />,
        confirmLabel: "Reject",
        onConfirm: () =>
          void improveStep(async () => {
            await requireClient().request("improve.candidates.reject", {
              candidateId,
              reason: "rejected by operator",
            });
            return "Rejected. No files were changed.";
          }, "The rejection failed"),
      });
    },
    onRecordRun: (promotionId) => {
      const promotion = improvePromotions.find((item) => item.promotionId === promotionId);
      if (!promotion) return;
      const { successCount, requiredRuns } = promotion.shadow;
      const last = successCount + 1 >= requiredRuns;
      setConfirmRequest({
        title: last ? "Activate this improvement?" : "Record a clean run?",
        body: `Confirm that ${promotion.targetPath} worked as intended since the last run. This is clean run ${successCount + 1} of ${requiredRuns}${last ? ", and ends the trial" : ""}.`,
        details: <NamedItem label="Promotion" id={promotionId} />,
        confirmLabel: last ? "Activate" : "Record",
        tone: "primary",
        onConfirm: () =>
          void improveStep(async () => {
            await requireClient().request("improve.promotions.recordOutcome", {
              promotionId,
              passed: true,
            });
            return last ? "The improvement is active." : "Clean run recorded.";
          }, "The run could not be recorded"),
      });
    },
    onRollback: (promotionId) => {
      const promotion = improvePromotions.find((item) => item.promotionId === promotionId);
      setConfirmRequest({
        title: "Roll back this improvement?",
        body: `${promotion?.targetPath ?? promotionId} goes back to its content before the improvement was approved. Later edits to it are replaced too.`,
        details: <NamedItem label="Candidate" id={promotion?.candidateId ?? promotionId} />,
        confirmLabel: "Roll back",
        onConfirm: () =>
          void improveStep(async () => {
            await requireClient().request(RECOVERY_METHODS.rollback, {
              promotionId,
              reason: "manual operator rollback",
              requestedBy: "operator",
            });
            return "Rolled back. The earlier content is in place.";
          }, "The rollback failed"),
      });
    },
  };

  const agentActions: AgentActions = {
    onSaveAgent: async (id, input) => {
      const method = id ? "agents.update" : "agents.create";
      const saved = await requireClient().request<AgentProfileView>(method, {
        ...input,
        ...(id ? { id } : {}),
      });
      notify("success", id ? `Saved ${saved.name}.` : `Created ${saved.name}.`);
      void load("agents");
    },
    onDeleteAgent: (agent) => {
      const rules = routingRules.filter((rule) => rule.targetAgentId === agent.id).length;
      setConfirmRequest({
        title: `Delete ${agent.name}?`,
        body: `Its instructions and permissions are removed for good. Files in its workspace stay.${
          rules > 0
            ? ` ${rules} routing rule${rules === 1 ? " still sends" : "s still send"} messages to it, and those will fail until you change ${rules === 1 ? "it" : "them"}.`
            : ""
        }`,
        confirmLabel: "Delete agent",
        onConfirm: () =>
          void changeAgents(
            () => requireClient().request("agents.delete", { id: agent.id }),
            `Deleted ${agent.name}.`
          ),
      });
    },
    onToggleAgent: (agent, enabled) =>
      void changeAgents(
        () => requireClient().request("agents.update", { id: agent.id, enabled }),
        `${agent.name} is ${enabled ? "enabled" : "disabled"}.`
      ),
    onSaveRoute: async (rule, replaces) => {
      await changeRoutes((rules) => {
        if (rule.id !== replaces && rules.some((item) => item.id === rule.id)) {
          throw new Error(`A rule with the ID ${rule.id} already exists.`);
        }
        return replaces
          ? rules.map((item) => (item.id === replaces ? rule : item))
          : [...rules, rule];
      });
      notify("success", `Saved rule ${rule.id}.`);
    },
    onDeleteRoute: (rule) =>
      setConfirmRequest({
        title: "Delete this routing rule?",
        body: `${rule.id} is removed. Messages it matched go to the next rule that fits.`,
        confirmLabel: "Delete rule",
        onConfirm: () =>
          void changeAgents(
            () => changeRoutes((rules) => rules.filter((item) => item.id !== rule.id)),
            `Deleted rule ${rule.id}.`
          ),
      }),
  };

  async function changeAgents(change: () => Promise<unknown>, done: string): Promise<void> {
    try {
      await change();
      notify("success", done);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "The change could not be saved");
    }
    void load("agents");
  }

  /** The gateway replaces the whole list, so start from its latest copy, not this page's. */
  async function changeRoutes(
    change: (rules: RoutingRuleView[]) => RoutingRuleView[]
  ): Promise<void> {
    const client = requireClient();
    const latest = await client.request<{ rules: RoutingRuleView[] }>("agents.routes.list");
    const saved = await client.request<{ rules: RoutingRuleView[] }>("agents.routes.set", {
      rules: change(latest.rules ?? []),
    });
    setRoutingRules(saved.rules);
  }

  const indexActions: SignedIndexActions = {
    request: (method, params) => requireClient().request(method, params),
    confirm: setConfirmRequest,
    notify,
    onChanged: () => {
      void load("indexes");
      void load("skills");
    },
  };

  const selectedWorkflow =
    discoveredWorkflows.find((item) => item.path === selectedWorkflowPath) ?? null;
  const selectedWorkflowRun =
    workflowRuns.find((item) => item.runId === selectedWorkflowRunId) ?? null;
  const selectedWorktree = worktrees.find((item) => item.runId === selectedWorktreeRunId) ?? null;

  async function inspectWorkflow(path: string): Promise<void> {
    if (path !== selectedWorkflowPath) {
      // Values for one workflow are unknown inputs to another.
      setWorkflowInputsJson("{}");
      setWorkflowFields([]);
    }
    setSelectedWorkflowPath(path);
    setWorkflowValidation(null);
    try {
      const validated = await clientRef.current?.request<WorkflowValidationShape>(
        "workflows.validate",
        { path }
      );
      if (validated) setWorkflowValidation(validated);
      if (validated?.workflow) setWorkflowFields(workflowInputFields(validated.workflow.inputs));
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Workflow validation failed");
    }
  }

  async function validateSelectedWorkflow(): Promise<void> {
    if (!selectedWorkflowPath) return;
    setWorkflowsBusy(true);
    try {
      const inputs = parseWorkflowInputs(workflowInputsJson);
      const validated = await clientRef.current?.request<WorkflowValidationShape>(
        "workflows.validate",
        { path: selectedWorkflowPath, inputs }
      );
      if (validated) setWorkflowValidation(validated);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Workflow validation failed");
    } finally {
      setWorkflowsBusy(false);
    }
  }

  async function runSelectedWorkflow(): Promise<void> {
    if (!selectedWorkflowPath) return;
    setWorkflowsBusy(true);
    try {
      const inputs = parseWorkflowInputs(workflowInputsJson);
      const run = await clientRef.current?.request<WorkflowRunShape>("workflows.run", {
        path: selectedWorkflowPath,
        inputs,
      });
      if (run?.runId) {
        setSelectedWorkflowRunId(run.runId);
        notify("success", `Workflow run ${run.runId} ${run.state}.`);
      }
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Workflow run failed");
    } finally {
      setWorkflowsBusy(false);
    }
  }

  async function cancelWorkflowRun(runId: string): Promise<void> {
    setWorkflowsBusy(true);
    try {
      await clientRef.current?.request("workflows.cancel", { runId });
      notify("success", `Cancelled workflow run ${runId}.`);
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Workflow cancel failed");
    } finally {
      setWorkflowsBusy(false);
    }
  }

  async function inspectWorkflowRun(runId: string): Promise<void> {
    setSelectedWorkflowRunId(runId);
    try {
      const run = await clientRef.current?.request<WorkflowRunShape>("workflows.status", {
        runId,
      });
      if (run) {
        setWorkflowRuns((prev) => [run, ...prev.filter((item) => item.runId !== run.runId)]);
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to load workflow run");
    }
  }

  async function inspectWorktreeDiff(runId: string): Promise<void> {
    setSelectedWorktreeRunId(runId);
    setWorkflowsBusy(true);
    try {
      const preview = await clientRef.current?.request<WorktreeDiffShape>("vcs.worktree.diff", {
        runId,
      });
      if (preview) setWorktreeDiff(preview);
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Unable to inspect worktree diff");
    } finally {
      setWorkflowsBusy(false);
    }
  }

  function confirmRemoveWorktree(runId: string): void {
    setConfirmRequest({
      title: "Remove this worktree?",
      body: `The isolated worktree for ${runId} is deleted, including changes that were not committed.`,
      confirmLabel: "Remove worktree",
      onConfirm: () => void removeWorktree(runId),
    });
  }

  async function removeWorktree(runId: string): Promise<void> {
    setWorkflowsBusy(true);
    try {
      await clientRef.current?.request("vcs.worktree.remove", { runId });
      notify("success", `Removed worktree ${runId}.`);
      if (selectedWorktreeRunId === runId) {
        setSelectedWorktreeRunId("");
        setWorktreeDiff(null);
      }
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Worktree remove failed");
    } finally {
      setWorkflowsBusy(false);
    }
  }

  async function requestRemotePush(runId: string): Promise<void> {
    setWorkflowsBusy(true);
    setVcsPushNotice(
      "Remote push requires vcs.remotePush plus explicit approval of the current diff. Approve the pending request if it appears."
    );
    try {
      await inspectWorktreeDiff(runId);
      await clientRef.current?.request("vcs.remotePush", { runId, remote: "origin" });
      setVcsPushNotice(`Remote push completed for ${runId}.`);
      notify("success", `Remote push completed for ${runId}.`);
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Remote push failed";
      setVcsPushNotice(message);
      notify("error", message);
    } finally {
      setWorkflowsBusy(false);
    }
  }

  const auditSource = useMemo<AuditSource>(
    () => ({
      query: (params) => requireClient().request<AuditPage>("audit.query", params),
      verify: () => requireClient().request<AuditCheck>("audit.verify"),
      subscribe: subscribeAudit,
      epoch: connectionEpoch,
    }),
    [connectionEpoch]
  );

  function newChat(): void {
    if (route.workspace?.kind === "bot") {
      if (route.workspace.tab === "chat") document.getElementById("new-bot-thread")?.click();
      else navigate("#/bots/" + route.workspace.botId + "/chat");
      return;
    }
    openSession(createSessionId());
    focusComposer();
  }

  function writeMessage(): void {
    if (route.workspace?.kind === "bot" && route.workspace.tab !== "chat")
      navigate("#/bots/" + route.workspace.botId + "/chat");
    if (route.area !== "chat") openSession(sessionIdRef.current);
    focusComposer();
  }

  function moveInList(step: 1 | -1): boolean {
    const selector = LIST_ITEMS[route.view];
    if (!selector) return false;
    const items = [...document.querySelectorAll<HTMLElement>(selector)];
    const current = items.findIndex((item) => item.contains(document.activeElement));
    const next = items[nextListIndex(current, items.length, step)];
    next?.focus();
    return next !== undefined;
  }

  function runShortcut(action: ShortcutAction): boolean {
    switch (action.type) {
      case "palette":
        // The wizard has unsaved steps, so nothing may navigate away beneath it.
        if (!wizardOpen) setOverlay((open) => (open === "palette" ? null : "palette"));
        return true;
      case "new-chat":
        newChat();
        return true;
      case "focus-composer":
        writeMessage();
        return true;
      case "help":
        setOverlay("help");
        return true;
      case "go":
        navigate(areaHref(action.area, sessionIdRef.current));
        return true;
      case "move":
        return moveInList(action.step);
      default: {
        const exhaustive: never = action;
        return exhaustive;
      }
    }
  }

  const matchShortcut = useRef(createShortcutMatcher());
  const latestShortcut = useRef(runShortcut);
  latestShortcut.current = runShortcut;
  useEffect(() => {
    if (!opened) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // A focused table row already moved on J or K.
      if (event.defaultPrevented) return;
      const action = matchShortcut.current(event, {
        typing: isTypingTarget(event.target),
        modalOpen: isModalOpen(document),
      });
      if (action && latestShortcut.current(action)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [opened]);

  function runCommand(command: Command): void {
    // Close first, so focus returns to the page before the command moves it. An
    // open confirmation is cancelled: the operator chose something else.
    flushSync(() => {
      setOverlay(null);
      setConfirmRequest(null);
    });
    command.run();
  }

  async function verifyAuditNow(): Promise<void> {
    try {
      const check = await requireClient().request<AuditCheck>("audit.verify");
      if (check.ok) {
        notify("success", `Audit chain verified: ${check.count.toLocaleString()} events intact.`);
      } else {
        notify("error", `The audit chain is broken at event ${check.brokenAt ?? "unknown"}.`);
      }
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "The audit check could not run");
    }
  }

  function applyPreset(preset: PosturePresetView): void {
    void updateSettings(
      {
        capabilities: preset.capabilities,
        regulatory: { enabled: preset.regulatoryEnabled },
      },
      `Applied the ${preset.label} preset.`,
      "The preset could not be applied"
    );
  }

  function currentCommands(): Command[] {
    const activePreset = settings ? matchingPreset(settings, presets) : undefined;
    return consoleCommands({
      modifier: MODIFIER,
      sessionId,
      sessions: sessions.map((item) => ({ id: item.sessionId, title: sessionTitle(item) })),
      presets:
        settings && meta.length > 0
          ? presets.map((preset) => ({ ...preset, current: preset === activePreset }))
          : [],
      theme,
      regulatoryReady: settings !== null && connection.phase === "online",
      regulatoryOn: settings?.regulatory.enabled === true,
      activeSubagents: subagents.filter(isSubagentActive).length,
      persistentRunActive: persistentRun !== null && !isRunFinished(persistentRun),
      go: navigate,
      openSession,
      setTheme,
      newChat,
      focusComposer: writeMessage,
      showShortcuts: () => setOverlay("help"),
      verifyAudit: () => void verifyAuditNow(),
      refreshAll: () => {
        void loadVersion();
        void Promise.all(PANEL_LOAD_KEYS.map(load)).then(() =>
          notify("success", "Everything is up to date.")
        );
      },
      checkProviders: () => {
        navigate("#/settings/providers");
        void checkProviderHealth();
      },
      checkIntegrity: () => void checkIntegrityNow(),
      openWizard: () => setWizardOpen(true),
      confirm: {
        preset: (id) => {
          const preset = presets.find((item) => item.id === id);
          if (!preset || !settings) return;
          if (preset === activePreset) notify("success", `${preset.label} is already in use.`);
          else setConfirmRequest(presetRequest(preset, settings, meta, () => applyPreset(preset)));
        },
        regulatory: confirmRegulatory,
        stopSubagents: confirmKillAllSubagents,
        stopPersistentRun: confirmStopPersistentRun,
        signOut: () =>
          setConfirmRequest({
            title: "Sign out?",
            body: "This tab forgets the gateway token. You need the token, or a new launch link, to come back.",
            confirmLabel: "Sign out",
            tone: "primary",
            onConfirm: signOut,
          }),
      },
    });
  }

  if (!opened) {
    return (
      <>
        <ConnectionGate
          // A sign-out or failed attempt starts from fresh field values.
          key={target ? "attempt" : "signed-out"}
          gateway={gateway}
          initialToken={target?.token ?? ""}
          connecting={target !== null && gateError === null}
          error={gateError}
          onConnect={(nextGateway, token) => {
            setGateError(null);
            setGateway(nextGateway);
            setTarget({ gateway: nextGateway, token });
          }}
        />
        <ToastRegion toasts={toasts} onDismiss={dismiss} />
      </>
    );
  }

  const enabledCount = meta.filter((cap) => settings?.capabilities[cap.key]?.enabled).length;
  const regulatoryOn = !!settings?.regulatory.enabled;
  const online = connection.phase === "online";
  const activeChat = sessionChat(chat, sessionId);
  const savedSession = sessions.find((item) => item.sessionId === sessionId);
  const conversationTitle = savedSession
    ? sessionTitle(savedSession)
    : activeChat.turns.find((turn) => turn.user?.text)?.user?.text || "New conversation";
  const counts: NavCounts = {
    approvals: approvals.length,
    sources: sources.length,
    jobs: jobs.length,
    capabilities: enabledCount,
  };

  function slot(key: PanelLoadKey, node: ReactNode): ReactNode {
    return (
      <PanelSlot
        title={PANEL_LOAD_TITLES[key]}
        state={panelLoads[key]}
        onRetry={() => void load(key)}
      >
        {node}
      </PanelSlot>
    );
  }

  const respond = (id: string, approved: boolean): void => void respondApproval(id, approved);
  // Requests this conversation does not already show as a card.
  const inlineIds = new Set(
    activeChat.turns.flatMap((turn) =>
      turn.steps.map((step) => (step.state === "waiting" ? step.approvalId : undefined))
    )
  );
  const restoreBlocked = restoreBlockedReason(integrityLockdown, integrityStatus);
  const approvalsElsewhere = approvals.filter((item) => !inlineIds.has(item.id));

  function renderView(): ReactNode {
    switch (route.view) {
      case "conversation":
        return (
          <ChatView
            sessionId={sessionId}
            title={conversationTitle}
            chat={activeChat}
            loading={online && activeChat.savedCount === null && !panelLoads.transcript?.error}
            online={online}
            settings={settings}
            sourceCount={sources.length}
            posture={postureLabel(settings, presets)}
            agents={agentProfiles.filter((agent) => agent.enabled)}
            visionReady={hasVisionProvider(settings)}
            onDraft={(patch) => dispatchChat({ type: "draft/changed", sessionId, patch })}
            onSend={(input) => void sendPrompt(sessionId, input)}
            onStop={() => void stopTurn(sessionId)}
            onDismissFailure={() => dispatchChat({ type: "failure/dismissed", sessionId })}
            onRespond={respond}
            approvals={approvals}
            responding={responding}
            notice={
              <>
                <ApprovalBanner approvals={approvalsElsewhere} />
                {panelLoads.transcript?.error ? (
                  <ErrorState
                    title={PANEL_LOAD_TITLES.transcript}
                    detail={panelLoads.transcript.error}
                    onRetry={() => void load("transcript")}
                  />
                ) : null}
              </>
            }
            renderSessions={(close) => (
              <PanelSlot
                title={PANEL_LOAD_TITLES.sessions}
                state={panelLoads.sessions}
                onRetry={() => void load("sessions")}
              >
                <SessionsPanel
                  sessions={sessions}
                  activeSessionId={sessionId}
                  searchQuery={sessionSearch}
                  searchHits={sessionHits}
                  searching={sessionSearching}
                  disabled={!online}
                  onNewSession={() => {
                    close();
                    openSession(createSessionId());
                  }}
                  onSelectSession={(next) => {
                    close();
                    openSession(next);
                  }}
                  onSearchQuery={setSessionSearch}
                  onSearch={(event) => {
                    event.preventDefault();
                    void (async () => {
                      const query = sessionSearch.trim();
                      if (!query) {
                        setSessionHits([]);
                        return;
                      }
                      setSessionSearching(true);
                      try {
                        const result = await clientRef.current?.request<{
                          hits: SessionSearchHit[];
                        }>("sessions.search", { query });
                        setSessionHits(result?.hits ?? []);
                      } catch (err: unknown) {
                        notify(
                          "error",
                          err instanceof Error ? err.message : "Session search failed"
                        );
                      } finally {
                        setSessionSearching(false);
                      }
                    })();
                  }}
                />
              </PanelSlot>
            )}
          />
        );
      case "approvals":
        return slot(
          "approvals",
          <ApprovalInbox
            approvals={approvalItems}
            responding={responding}
            onRespond={respond}
            onClearClosed={() => setApprovalItems(pendingApprovals)}
          />
        );
      case "audit":
        return <AuditPanel source={auditSource} />;
      case "improve":
        return slot(
          "improve",
          <ImprovePanel
            lockdown={{ active: integrityLockdown.active, restoreBlocked }}
            evidence={improveEvidence}
            lessons={improveLessons}
            candidates={improveCandidates}
            promotions={improvePromotions}
            selectedCandidate={selectedCandidate}
            selectedEvidence={selectedEvidence}
            selectedLesson={selectedLesson}
            busy={improveBusy}
            onRefresh={() => void refreshImprove()}
            onSelectCandidate={(candidateId) => void inspectImproveCandidate(candidateId)}
            onSelectEvidence={(evidenceId) => void inspectImproveEvidence(evidenceId)}
            onSelectLesson={(lessonId) => void inspectImproveLesson(lessonId)}
            actions={improveActions}
          />
        );
      case "observability":
        return slot(
          "agents",
          <ObservabilityPanel
            spans={timelineSpans}
            summary={usageSummary}
            onRefresh={() => void load("agents")}
            onLoadRun={(runId) =>
              requireClient().request<RunTimelineView>("observability.timeline.getRun", { runId })
            }
          />
        );
      case "snapshots":
        return slot(
          "snapshots",
          <SnapshotsPanel
            snapshots={snapshots}
            onRefresh={() => void refreshSnapshots()}
            restoreBlocked={restoreBlocked}
            onRestore={confirmRestoreSnapshot}
          />
        );
      case "schedules":
        return (
          <>
            {slot(
              "schedules",
              <CronPanel
                jobs={jobs}
                cronName={cronName}
                cronExpr={cronExpr}
                cronChannel={cronChannel}
                cronRegulatory={cronRegulatory}
                cronPrompt={cronPrompt}
                onName={setCronName}
                onExpr={setCronExpr}
                onChannel={setCronChannel}
                onRegulatory={setCronRegulatory}
                onPrompt={setCronPrompt}
                onCreate={(event) => void createCron(event)}
                onToggle={(id, enabled) => void setCronEnabled(id, enabled)}
                onTrigger={(id) => void triggerCron(id)}
                onDelete={(id) => confirmDeleteCron(id)}
              />
            )}
            {slot(
              "history",
              <SchedulerHistoryPanel
                jobs={jobs}
                runs={schedulerRuns}
                receipts={schedulerReceipts}
                onRefresh={() => void load("history")}
              />
            )}
          </>
        );
      case "workflows":
        return slot(
          "workflows",
          <WorkflowsVcsPanel
            lockdownActive={integrityLockdown.active}
            workflows={discoveredWorkflows}
            runs={workflowRuns}
            worktrees={worktrees}
            selectedWorkflow={selectedWorkflow}
            selectedRun={selectedWorkflowRun}
            selectedWorktree={selectedWorktree}
            validation={workflowValidation}
            diff={worktreeDiff}
            inputFields={workflowFields}
            inputsJson={workflowInputsJson}
            worktreeError={worktreeError}
            pushNotice={vcsPushNotice}
            busy={workflowsBusy}
            onRefresh={() => void refreshWorkflowsVcs()}
            onSelectWorkflow={(path) => void inspectWorkflow(path)}
            onSelectRun={(runId) => void inspectWorkflowRun(runId)}
            onSelectWorktree={(runId) => {
              setSelectedWorktreeRunId(runId);
              setWorktreeDiff(null);
              setVcsPushNotice("");
            }}
            onInputsJson={setWorkflowInputsJson}
            onValidate={() => void validateSelectedWorkflow()}
            onRun={() => void runSelectedWorkflow()}
            onCancel={(runId) =>
              setConfirmRequest({
                title: "Cancel this workflow run?",
                body: `${runId} stops at its current step and cannot be resumed. Steps that already finished are not undone.`,
                confirmLabel: "Cancel run",
                onConfirm: () => void cancelWorkflowRun(runId),
              })
            }
            onInspectDiff={(runId) => void inspectWorktreeDiff(runId)}
            onRemoveWorktree={(runId) => confirmRemoveWorktree(runId)}
            onRemotePush={(runId) => void requestRemotePush(runId)}
          />
        );
      case "persistent":
        return slot(
          "persistent",
          <PersistentRunCard
            run={persistentRun}
            online={online}
            outcome={persistOutcome}
            verification={persistVerification}
            constraints={persistConstraints}
            boundaries={persistBoundaries}
            stopWhen={persistStopWhen}
            profile={persistProfile}
            gateCommand={persistGate}
            allowUnverified={persistAllowUnverified}
            onOutcome={setPersistOutcome}
            onVerification={setPersistVerification}
            onConstraints={setPersistConstraints}
            onBoundaries={setPersistBoundaries}
            onStopWhen={setPersistStopWhen}
            onProfile={setPersistProfile}
            onGateCommand={setPersistGate}
            onAllowUnverified={setPersistAllowUnverified}
            onStart={(event) => void startPersistentRun(event)}
            onPause={() => void pausePersistentRun()}
            onResume={() => void resumePersistentRun()}
            onStop={confirmStopPersistentRun}
            onRollback={confirmRollbackPersistentRun}
          />
        );
      case "subagents":
        return slot(
          "subagents",
          <SubagentsPanel
            subagents={subagents}
            onRefresh={() => void refreshSubagents()}
            onKill={confirmKillSubagent}
            onKillAll={() => confirmKillAllSubagents()}
          />
        );
      case "sources":
        return slot(
          "sources",
          <SourcesPanel
            sources={sources}
            srcTitle={srcTitle}
            srcUri={srcUri}
            srcVersion={srcVersion}
            srcText={srcText}
            onTitle={setSrcTitle}
            onUri={setSrcUri}
            onVersion={setSrcVersion}
            onText={setSrcText}
            onIngest={(event) => void ingestSource(event)}
            onRemove={(id) => confirmRemoveSource(id)}
          />
        );
      case "skills":
        return slot(
          "skills",
          <SkillsPanel
            skills={skills}
            invalidSkills={invalidSkills}
            selectedName={selectedSkillName}
            selectedInvalid={selectedSkillInvalid}
            view={skillView}
            editorOpen={skillEditorOpen}
            editorName={skillEditorName}
            editorContent={skillEditorContent}
            validation={skillValidation}
            validating={skillValidating}
            saving={skillSaving}
            saveResult={skillSaveResult}
            onRefresh={() => void refreshSkills()}
            onSelect={(name) => void loadSkillView(name)}
            onSelectInvalid={(skill) => void loadSkillView(skill.name, skill.layer, true)}
            onNew={() => openNewSkill()}
            onEdit={() => openSkillEditor()}
            onEditorName={(value) => {
              setSkillEditorName(value);
              scheduleSkillValidation(value, skillEditorContent);
            }}
            onEditorContent={(value) => {
              setSkillEditorContent(value);
              const nextName = skillEditorName || extractSkillName(value);
              scheduleSkillValidation(nextName, value);
            }}
            onCancelEdit={() => {
              setSkillEditorOpen(false);
              setSkillValidation(null);
            }}
            onSave={(event) => void saveSkillDraft(event)}
            onOpenSnapshots={() => navigate("#/activity/snapshots")}
          />
        );
      case "indexes":
        return slot(
          "indexes",
          <SignedIndexPanel
            keys={indexKeys}
            lastVerification={indexVerification}
            importedSkills={importedSkills}
            actions={indexActions}
            onRefresh={() => void load("indexes")}
          />
        );
      case "plugins":
        return slot(
          "plugins",
          <PluginPanels
            panels={pluginPanels}
            client={clientRef.current}
            onRefresh={() => void load("plugins")}
          />
        );
      case "agents":
        return slot(
          "agents",
          <AgentsRoutingPanel
            agents={agentProfiles}
            routes={routingRules}
            messages={agentMessages}
            meta={meta}
            actions={agentActions}
            onRefresh={() => void load("agents")}
          />
        );
      case "capabilities":
        return slot(
          "capabilities",
          <CapabilitiesPanel
            meta={meta}
            settings={settings}
            presets={presets}
            enabledCount={enabledCount}
            online={online}
            focusKey={route.capability}
            onMode={changeCapability}
            onPreset={applyPreset}
            onRegulatory={confirmRegulatory}
            onTestPolicy={(params) =>
              requireClient().request<PolicyVerdict>("policy.testToolCall", params)
            }
          />
        );
      case "providers":
        return slot(
          "providers",
          <ProvidersMediaPanel
            catalog={providerCatalog}
            health={providerHealth}
            artifacts={artifacts}
            selectedArtifact={selectedArtifact}
            busy={providersBusy}
            onRefresh={() => void load("providers")}
            onCheckHealth={() => void checkProviderHealth()}
            onSelectArtifact={(artifactId) => void inspectArtifact(artifactId)}
          />
        );
      case "channels":
        return slot(
          "channels",
          <ExternalChannelsPanel
            channels={channels}
            receipts={channelReceipts}
            approvals={approvals}
            responding={responding}
            busy={providersBusy}
            onRefresh={() => void load("channels")}
            onRespondApproval={respond}
          />
        );
      case "desk":
        return <DeskPanel gateway={gateway} token={target?.token ?? ""} />;
      case "connection":
        return (
          <ConnectionPanel
            gateway={gateway}
            phase={connection.phase}
            version={version}
            onChangeGateway={signOut}
            setupSkipped={setupProgress?.status === "skipped"}
            onOpenWizard={() => setWizardOpen(true)}
          />
        );
      default: {
        const exhaustive: never = route.view;
        return exhaustive;
      }
    }
  }

  return (
    <>
      <BotPlatformProvider
        approvals={approvals}
        initial={initialWorkspace}
        client={clientRef.current?.bots}
        base={gateway}
        online={online}
        route={route}
        regulatory={regulatoryOn}
      >
        <AppShell
          route={route}
          sessionId={sessionId}
          counts={counts}
          connection={connection}
          gateway={gateway}
          version={version}
          modifier={MODIFIER}
          integrityBanner={
            <IntegrityBanner
              lockdown={integrityLockdown}
              status={integrityStatus}
              snapshots={snapshots}
              promotions={improvePromotions}
              onRecheck={recheckIntegrity}
              onRestore={confirmRestoreSnapshot}
              onRollback={improveActions.onRollback}
            />
          }
          approvals={approvals}
          regulatoryOn={regulatoryOn}
          regulatoryReady={settings !== null && online}
          onToggleRegulatory={confirmRegulatory}
          onOpenWizard={() => setWizardOpen(true)}
          onOpenPalette={() => setOverlay("palette")}
          onOpenHelp={() => setOverlay("help")}
          onSignOut={signOut}
          onRetryConnection={() => supervisorRef.current?.retryNow()}
        >
          {/* Safety data must never fail silently, so these errors show in every area. */}
          {(["approvals", "integrity"] as const).map((key) =>
            panelLoads[key]?.error && !(key === "approvals" && route.view === "approvals") ? (
              <ErrorState
                key={key}
                title={PANEL_LOAD_TITLES[key]}
                detail={panelLoads[key]?.error}
                onRetry={() => void load(key)}
              />
            ) : null
          )}
          {route.area === "activity" && route.view !== "improve" ? (
            <ImproveBanner promotions={improvePromotions} />
          ) : null}
          <BotPage route={route}>{route.workspace ? null : renderView()}</BotPage>
        </AppShell>
        {wizardOpen ? (
          <OnboardingWizard
            client={clientRef.current}
            settings={settings}
            providers={providers}
            presets={presets}
            meta={meta}
            sourceCount={sources.length}
            initialStep={
              // Later steps assume a saved provider.
              setupProgress?.status === "skipped" && !needsProviderOnboarding(settings)
                ? setupProgress.step
                : 1
            }
            approvals={approvals}
            responding={responding}
            onSettings={(next) => setSettings(next)}
            onSources={(next) => setSources(next)}
            onApproval={respond}
            onComplete={() => recordSetup(true, 4)}
            onStartTask={startFirstTask}
            onClose={closeWizard}
          />
        ) : null}
        <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
        {/* Last, so it opens above any other dialog. */}
        {overlay === "palette" ? (
          <CommandPalette
            commands={currentCommands()}
            onClose={() => setOverlay(null)}
            onRun={runCommand}
          />
        ) : null}
        {overlay === "help" ? (
          <ShortcutHelp modifier={MODIFIER} onClose={() => setOverlay(null)} />
        ) : null}
      </BotPlatformProvider>
      <ToastRegion toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
