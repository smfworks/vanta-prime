import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { GatewayClient } from "./rpcClient.js";
import {
  OnboardingWizard,
  type WizardPreset,
  type WizardProviderEntry,
} from "./OnboardingWizard.js";
import {
  isWizardDismissed,
  markWizardDismissed,
  needsProviderOnboarding,
} from "./wizardStorage.js";
import {
  SessionsPanel,
  createSessionId,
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
import { formatRoute, navigate, parseRoute, replaceRoute, useRoute } from "./router.js";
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
  StreamItem,
  SubagentShape,
  TranscriptEntry,
  TriggerResult,
  VerdictChip,
} from "./types.js";
import { AppShell } from "./components/AppShell.js";
import { ApprovalBanner } from "./components/ApprovalBanner.js";
import { AuditPanel } from "./components/AuditPanel.js";
import { CapabilitiesPanel } from "./components/CapabilitiesPanel.js";
import { ConnectionGate } from "./components/ConnectionGate.js";
import { ConnectionPanel } from "./components/ConnectionPanel.js";
import { CronPanel } from "./components/CronPanel.js";
import { ImproveBanner } from "./components/ImproveBanner.js";
import { ImprovePanel } from "./components/ImprovePanel.js";
import { WorkflowsVcsPanel } from "./components/WorkflowsVcsPanel.js";
import { ProvidersMediaPanel } from "./components/ProvidersMediaPanel.js";
import { ExternalChannelsPanel } from "./components/ExternalChannelsPanel.js";
import { SchedulerHistoryPanel } from "./components/SchedulerHistoryPanel.js";
import { AgentsRoutingPanel } from "./components/AgentsRoutingPanel.js";
import { SignedIndexPanel } from "./components/SignedIndexPanel.js";
import { ObservabilityPanel } from "./components/ObservabilityPanel.js";
import { IconFolder } from "./components/icons.js";
import { PanelSlot } from "./components/PanelSlot.js";
import {
  Button,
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
import { StreamPanel } from "./components/StreamPanel.js";
import { SubagentsPanel } from "./components/SubagentsPanel.js";
import {
  PersistentRunCard,
  type PersistentRunShape,
} from "./components/PersistentRunCard.js";
import type {
  ImproveCandidateRecord,
  ImproveCandidateView,
  ImproveEvidenceRow,
  ImproveLessonRecord,
  ImprovePromotionRecord,
  ImprovePromotionView,
} from "./improveUi.js";
import {
  parseWorkflowInputs,
  type DiscoveredWorkflowShape,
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
import type {
  AgentMessageView,
  AgentProfileView,
  ImportedSkillView,
  IndexVerificationView,
  RoutingRuleView,
  TimelineSpanView,
  TrustedIndexKeyView,
  UsageSummaryView,
} from "./phase7Ui.js";

let streamSeq = 1;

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
    typeof injected === "number" &&
    Number.isInteger(injected) &&
    injected > 0 &&
    injected < 65536
      ? injected
      : null;
  return resolveGatewayHttpBase({
    hostname: window.location.hostname || "127.0.0.1",
    injectedPort,
    configured: import.meta.env.VITE_VANTA_GATEWAY as string | undefined,
    saved: readSavedGatewayAddress(),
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
  const { toasts, notify, dismiss } = useToasts();
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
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
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [meta, setMeta] = useState<CapMeta[]>([]);
  const [settings, setSettings] = useState<SettingsShape | null>(null);
  const [sources, setSources] = useState<SourceShape[]>([]);
  const [audit, setAudit] = useState<AuditShape[]>([]);
  const [jobs, setJobs] = useState<CronShape[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotShape[]>([]);
  const [subagents, setSubagents] = useState<SubagentShape[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [integrityLockdown, setIntegrityLockdown] = useState<IntegrityLockdownShape>({
    active: false,
    reason: "",
    detectedAt: "",
  });
  const [stream, setStream] = useState<StreamItem[]>([]);

  const [prompt, setPrompt] = useState("");
  const [turnRunning, setTurnRunning] = useState(false);
  const [auditCheck, setAuditCheck] = useState<string>("");
  const [sessionId, setSessionId] = useState<string>(
    () => parseRoute(window.location.hash).sessionId ?? readStoredSessionId()
  );
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [sessionSearch, setSessionSearch] = useState("");
  const [sessionHits, setSessionHits] = useState<SessionSearchHit[]>([]);
  const [sessionSearching, setSessionSearching] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [streaming, setStreaming] = useState(false);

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
  const [selectedPromotion, setSelectedPromotion] = useState<ImprovePromotionView | null>(null);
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
  const [indexVerification, setIndexVerification] = useState<IndexVerificationView | null>(
    null
  );
  const [importedSkills, setImportedSkills] = useState<ImportedSkillView[]>([]);
  const [timelineSpans, setTimelineSpans] = useState<TimelineSpanView[]>([]);
  const [usageSummary, setUsageSummary] = useState<UsageSummaryView | null>(null);

  const [cronName, setCronName] = useState("");
  const [cronExpr, setCronExpr] = useState("0 2 * * *");
  const [cronPrompt, setCronPrompt] = useState("");
  const [cronRegulatory, setCronRegulatory] = useState(false);
  const [cronChannel, setCronChannel] = useState("web");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardAutoChecked, setWizardAutoChecked] = useState(false);
  const [providers, setProviders] = useState<{
    activeId: string;
    entries: WizardProviderEntry[];
  } | null>(null);
  const [presets, setPresets] = useState<WizardPreset[]>([]);

  const clientRef = useRef<GatewayClient | null>(null);
  const supervisorRef = useRef<ConnectionSupervisor | null>(null);
  const sessionIdRef = useRef(sessionId);

  /** Adds a live event to the conversation. Results of other actions use notify(). */
  function pushStream(kind: StreamItem["kind"], text: string, chip?: VerdictChip): void {
    setStream((prev) =>
      [...prev, { id: streamSeq++, kind, text, chip, at: Date.now() }].slice(-200)
    );
  }

  function requireClient(): GatewayClient {
    if (!clientRef.current) throw new Error("The gateway is not connected.");
    return clientRef.current;
  }

  /** Each loader owns one data domain, so a failure stays with the panels it feeds. */
  const loaders: Record<PanelLoadKey, () => Promise<void>> = {
    approvals: async () => {
      const res = await requireClient().request<{ approvals: ApprovalRecord[] }>("approval.list");
      setApprovals(res.approvals);
    },
    integrity: async () => {
      const res = await requireClient().request<IntegrityStatusShape>("integrity.status");
      if (res.lockdown) setIntegrityLockdown(res.lockdown);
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
    transcript: async () => {
      const wanted = sessionIdRef.current;
      const page = await requireClient().request<{ entries: TranscriptEntry[] }>("sessions.get", {
        sessionId: wanted,
      });
      // The operator may have switched sessions while this was loading.
      if (sessionIdRef.current === wanted) setTranscript(page.entries ?? []);
    },
    audit: async () => {
      const res = await requireClient().request<{ events: AuditShape[] }>("audit.tail", {
        limit: 50,
      });
      setAudit(res.events);
    },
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
        client
          .request<{ spans: TimelineSpanView[] }>("observability.timeline.list")
          .then((res) => setTimelineSpans(res.spans ?? [])),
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
  const refreshAudit = () => load("audit");
  const refreshSkills = () => load("skills");
  const refreshSnapshots = () => load("snapshots");
  const refreshSubagents = () => load("subagents");
  const refreshImprove = () => load("improve");
  const refreshWorkflowsVcs = () => load("workflows");

  function activateSession(nextSessionId: string): void {
    sessionIdRef.current = nextSessionId;
    setSessionId(nextSessionId);
    persistSessionId(nextSessionId);
    setStreaming(false);
    setStreamingText("");
    setStream([]);
    setTranscript([]);
    setPersistentRun(null);
    void load("transcript");
    void load("persistent");
  }

  function openSession(nextSessionId: string): void {
    setSessionsOpen(false);
    navigate(formatRoute({ area: "chat", view: "conversation", sessionId: nextSessionId }));
  }

  // The URL names the active conversation, so reload, back and forward all work.
  useEffect(() => {
    if (route.area !== "chat") return;
    if (!route.sessionId) {
      replaceRoute(
        formatRoute({ area: "chat", view: "conversation", sessionId: sessionIdRef.current })
      );
    } else if (route.sessionId !== sessionIdRef.current) {
      activateSession(route.sessionId);
    }
  }, [route.area, route.sessionId]);

  useEffect(() => {
    setSessionsOpen(false);
    const label = viewById(route.area, route.view)?.label;
    document.title = `${route.area === "chat" ? "Chat" : label} · Vanta Prime`;
    window.scrollTo(0, 0);
  }, [route.area, route.view]);

  useEffect(() => {
    if (!sessionsOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setSessionsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sessionsOpen]);

  function returnToGate(error: GatewayConnectionError | null): void {
    setOpened(false);
    setGateError(error);
    setPanelLoads({});
    setWizardOpen(false);
    setConfirmRequest(null);
    setWizardAutoChecked(false);
    // The next connection may be a different gateway, so carry nothing over.
    setVersion("");
    setSettings(null);
    setMeta([]);
    setApprovals([]);
    setIntegrityLockdown({ active: false, reason: "", detectedAt: "" });
    setSources([]);
    setJobs([]);
    setSessions([]);
    setTranscript([]);
    setStream([]);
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
        pushStream("delivery", `${String(params.channel ?? "")}: ${String(params.message ?? "")}`);
        notify("success", `Scheduled delivery to ${String(params.channel ?? "the console")}.`);
      }
      if (event === "approval.requested" && params.approval) {
        const next = params.approval as ApprovalRecord;
        setApprovals((prev) => [
          ...prev.filter((item) => item.id !== next.id),
          next,
        ]);
        pushStream("info", `Approval requested: ${next.summary}`);
      }
      if (event === "approval.resolved" && typeof params.approvalId === "string") {
        setApprovals((prev) =>
          prev.filter((item) => item.id !== params.approvalId)
        );
      }
      if (event === "skillsChanged") {
        if (Array.isArray(params.skills)) {
          setSkills(params.skills as SkillDiscoveryShape["skills"]);
        }
        if (Array.isArray(params.invalidSkills)) {
          setInvalidSkills(params.invalidSkills as InvalidSkillShape[]);
        }
      }
      if (event === "snapshot.taken" && params.snapshot) {
        const next = params.snapshot as SnapshotShape;
        setSnapshots((prev) => [next, ...prev.filter((item) => item.id !== next.id)]);
        pushStream("info", `Snapshot recorded for ${next.path} (${next.toolName}).`);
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
        const label =
          event === "subagent.killed"
            ? "killed"
            : event === "subagent.completed"
              ? "completed"
              : "spawned";
        pushStream("info", `Subagent ${String(next?.id ?? "")} ${label}.`);
      }
      if (event === "integrity.lockdown") {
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
      if (event === "agent.delta") {
        const deltaSession =
          typeof params.sessionId === "string" ? params.sessionId : "";
        if (deltaSession && deltaSession !== sessionIdRef.current) return;
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (!delta) return;
        setStreaming(true);
        setStreamingText((prev) => prev + delta);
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
        const cancelledSession =
          typeof params.sessionId === "string" ? params.sessionId : "";
        if (!cancelledSession || cancelledSession === sessionIdRef.current) {
          setStreaming(false);
        }
      }
      if (event === "agent.verdict") {
        const verdictStatus = String(params.status ?? "");
        const toolName = String(params.toolName ?? "tool");
        const reasons = Array.isArray(params.reasons)
          ? params.reasons.filter((item): item is string => typeof item === "string")
          : [];
        const chip: VerdictChip =
          verdictStatus === "repaired"
            ? "REPAIRED"
            : verdictStatus === "post_check_fail"
              ? "POST-CHECK FAIL"
              : verdictStatus === "pass"
                ? "PASS"
                : "FAIL";
        const detail = reasons.length > 0 ? ` — ${reasons.join("; ")}` : "";
        pushStream("verdict", `${toolName}${detail}`, chip);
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
    if (!isWizardDismissed() && needsProviderOnboarding(settings)) {
      setWizardOpen(true);
    }
  }, [connection.phase, settings, wizardAutoChecked]);

  function closeWizard(completed: boolean): void {
    markWizardDismissed();
    setWizardOpen(false);
    if (completed) notify("success", "Setup complete.");
    void refreshAudit();
    void load("onboarding");
  }

  async function checkProviderHealth(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    setProvidersBusy(true);
    try {
      const health = await client.request<{ results: ProviderHealthShape[] }>(
        "providers.health"
      );
      setProviderHealth(health.results ?? []);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Provider health check failed"
      );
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
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to load artifact provenance"
      );
    }
  }

  async function killSubagent(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        killed: boolean;
        record?: SubagentShape;
      }>("subagent.kill", { subagentId: id, reason: "operator kill switch" });
      if (res?.record) {
        setSubagents((prev) => [
          res.record!,
          ...prev.filter((item) => item.id !== res.record!.id),
        ]);
      } else {
        await refreshSubagents();
      }
      notify("success", `Kill requested for subagent ${id}.`);
      await refreshAudit();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Subagent kill failed");
    }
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
      notify("success", "Kill requested for all active subagents.");
      await refreshAudit();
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
          const result = await clientRef.current?.request<SkillValidateShape>(
            "skills.validate",
            { name, content }
          );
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
        await refreshAudit();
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
    const path = snapshots.find((item) => item.id === snapshotId)?.path ?? snapshotId;
    setConfirmRequest({
      title: "Restore this snapshot?",
      body: `${path} goes back to its content before the recorded change. Its current content is replaced.`,
      confirmLabel: "Restore",
      onConfirm: () => void restoreSnapshot(snapshotId),
    });
  }

  async function restoreSnapshot(snapshotId: string): Promise<void> {
    try {
      const result = await clientRef.current?.request<RestoreResult>(
        "snapshot.restore",
        { snapshotId }
      );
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
      await refreshAudit();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Snapshot restore failed");
    }
  }

  async function setCapability(
    key: string,
    next: Partial<{ enabled: boolean; approval: "ask" | "allow" }>
  ): Promise<void> {
    try {
      const res = await clientRef.current?.request<CapResult>(
        "settings.setCapability",
        { key, ...next }
      );
      if (res?.settings) setSettings(res.settings);
      await refreshAudit();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Capability update failed");
    }
  }

  async function toggleRegulatory(): Promise<void> {
    if (!settings) return;
    const next = !settings.regulatory.enabled;
    try {
      const res = await clientRef.current?.request<SettingsShape>(
        "settings.update",
        { regulatory: { enabled: next } }
      );
      if (res) setSettings(res);
      notify("success", `Regulatory mode is ${next ? "on: validated sources only" : "off"}.`);
      await refreshAudit();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Regulatory toggle failed");
    }
  }

  async function sendPrompt(e: FormEvent): Promise<void> {
    e.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    const turnSession = sessionIdRef.current;
    const isCurrent = (): boolean => sessionIdRef.current === turnSession;
    const sent: TranscriptEntry = {
      sessionId: turnSession,
      role: "user",
      content: text,
      timestamp: new Date().toISOString(),
    };
    setPrompt("");
    setTurnRunning(true);
    setStreaming(true);
    setStreamingText("");
    setTranscript((prev) => [...prev, sent]);
    try {
      const res = await requireClient().request<PromptResult>("agent.prompt", {
        sessionId: turnSession,
        prompt: text,
      });
      // The transcript is the only source of messages, so each turn appears once.
      if (isCurrent()) {
        await load("transcript");
        for (const blocked of res.blockedTools ?? []) {
          pushStream("block", `${blocked.toolName}: ${blocked.code} — ${blocked.reason}`);
        }
        if (res.cancelled || res.stopReason === "cancelled") {
          pushStream("info", "Turn cancelled.");
        }
      }
      await refreshSessions();
      await refreshAudit();
    } catch (err: unknown) {
      setPrompt((current) => (current.trim() ? current : text));
      setTranscript((prev) => prev.filter((entry) => entry !== sent));
      if (isConnectionClosed(err)) {
        notify(
          "error",
          "The connection closed before the reply arrived. Your message is back in the box. The gateway may already have it, so check the conversation before sending again."
        );
      } else {
        notify(
          "error",
          `Message not completed: ${err instanceof Error ? err.message : "the gateway did not say why"}. Your text is back in the box.`
        );
        // The gateway may have saved part of the turn before failing.
        if (isCurrent()) await load("transcript");
      }
    } finally {
      setStreaming(false);
      setStreamingText("");
      setTurnRunning(false);
    }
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

  async function stopTurn(): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        cancelled: boolean;
        sessionId: string;
      }>("agent.cancel", { sessionId });
      if (res && !res.cancelled) {
        notify("success", "No active turn to cancel.");
      }
    } catch (err: unknown) {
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
          `Ingested ${res.source.id} "${res.source.title}" (${res.chunkCount} chunks, sha256 ${res.source.sha256.slice(0, 12)}…).`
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
      const res = await clientRef.current?.request<{ sources: SourceShape[] }>(
        "sources.remove",
        { id }
      );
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
    try {
      const res = await clientRef.current?.request<{
        resolved: boolean;
        approval: ApprovalRecord;
      }>("approval.respond", { id, approved });
      if (res) {
        setApprovals((prev) => prev.filter((item) => item.id !== id));
        notify("success", `Approval ${res.approval.status}: ${res.approval.toolName}`);
      }
      await refreshAudit();
    } catch (err: unknown) {
      notify("error", err instanceof Error ? err.message : "Approval failed");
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
        setSelectedPromotion(null);
      }
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to load candidate"
      );
    }
  }

  async function inspectImprovePromotion(promotionId: string): Promise<void> {
    try {
      const view = await clientRef.current?.request<ImprovePromotionView>(
        "improve.promotions.get",
        { promotionId }
      );
      if (view) {
        setSelectedPromotion(view);
        if (view.candidate) {
          setSelectedCandidate({
            candidate: view.candidate,
            diffPreview: view.diffPreview,
            probe: view.probe,
            gates: view.gates,
          });
        }
      }
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to load promotion"
      );
    }
  }

  async function inspectImproveEvidence(evidenceId: string): Promise<void> {
    try {
      const row = await clientRef.current?.request<ImproveEvidenceRow>("evidence.get", {
        evidenceId,
      });
      if (row) setSelectedEvidence(row);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to load evidence bundle"
      );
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
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to load lesson"
      );
    }
  }

  async function approveImproveCandidate(candidateId: string): Promise<void> {
    setImproveBusy(true);
    try {
      await clientRef.current?.request("improve.promotions.promote", {
        candidateId,
        approvedBy: "operator",
      });
      notify("success", `Approved candidate ${candidateId} into shadow mode.`);
      await refreshImprove();
      await inspectImproveCandidate(candidateId);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Promotion approval failed"
      );
    } finally {
      setImproveBusy(false);
    }
  }

  async function rejectImproveCandidate(candidateId: string): Promise<void> {
    setImproveBusy(true);
    try {
      await clientRef.current?.request("improve.candidates.reject", {
        candidateId,
        reason: "rejected by operator",
      });
      notify("success", `Rejected candidate ${candidateId}.`);
      await refreshImprove();
      await inspectImproveCandidate(candidateId);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Candidate reject failed"
      );
    } finally {
      setImproveBusy(false);
    }
  }

  function confirmRollbackPromotion(promotionId: string): void {
    const path = improvePromotions.find((item) => item.promotionId === promotionId)?.targetPath;
    setConfirmRequest({
      title: "Roll back this improvement?",
      body: `${path ?? promotionId} goes back to its content before the improvement was approved.`,
      confirmLabel: "Roll back",
      onConfirm: () => void rollbackImprovePromotion(promotionId),
    });
  }

  async function rollbackImprovePromotion(promotionId: string): Promise<void> {
    setImproveBusy(true);
    try {
      await clientRef.current?.request("improve.promotions.rollback", {
        promotionId,
        reason: "manual operator rollback",
        requestedBy: "operator",
      });
      notify("success", `Rolled back promotion ${promotionId}.`);
      await refreshImprove();
      await inspectImprovePromotion(promotionId);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Promotion rollback failed"
      );
    } finally {
      setImproveBusy(false);
    }
  }

  const selectedWorkflow =
    discoveredWorkflows.find((item) => item.path === selectedWorkflowPath) ?? null;
  const selectedWorkflowRun =
    workflowRuns.find((item) => item.runId === selectedWorkflowRunId) ?? null;
  const selectedWorktree =
    worktrees.find((item) => item.runId === selectedWorktreeRunId) ?? null;

  async function inspectWorkflow(path: string): Promise<void> {
    setSelectedWorkflowPath(path);
    setWorkflowValidation(null);
    try {
      const validated = await clientRef.current?.request<WorkflowValidationShape>(
        "workflows.validate",
        { path }
      );
      if (validated) setWorkflowValidation(validated);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Workflow validation failed"
      );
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
      notify(
        "error",
        err instanceof Error ? err.message : "Workflow validation failed"
      );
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
      notify(
        "error",
        err instanceof Error ? err.message : "Workflow cancel failed"
      );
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
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to load workflow run"
      );
    }
  }

  async function inspectWorktreeDiff(runId: string): Promise<void> {
    setSelectedWorktreeRunId(runId);
    setWorkflowsBusy(true);
    try {
      const preview = await clientRef.current?.request<WorktreeDiffShape>(
        "vcs.worktree.diff",
        { runId }
      );
      if (preview) setWorktreeDiff(preview);
    } catch (err: unknown) {
      notify(
        "error",
        err instanceof Error ? err.message : "Unable to inspect worktree diff"
      );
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
      notify(
        "error",
        err instanceof Error ? err.message : "Worktree remove failed"
      );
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

  async function verifyAudit(): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        ok: boolean;
        count: number;
        brokenAt?: number;
      }>("audit.verify");
      if (res) {
        setAuditCheck(
          res.ok
            ? `Audit chain OK — ${res.count} events verified.`
            : `Audit chain BROKEN at event ${String(res.brokenAt)}.`
        );
      }
    } catch (err: unknown) {
      setAuditCheck(err instanceof Error ? err.message : "Audit verify failed");
    }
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

  const approvalCard = (
    <ApprovalBanner
      approvals={approvals}
      onRespond={(id, approved) => void respondApproval(id, approved)}
    />
  );

  function renderView(): ReactNode {
    switch (route.view) {
      case "conversation":
        return (
          <>
            {approvalCard}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
              <div className="lg:hidden">
                <Button onClick={() => setSessionsOpen(true)}>
                  <IconFolder /> Sessions
                </Button>
              </div>
              {/* One instance: a sidebar on wide screens, a drawer on narrow ones. */}
              <div
                role={sessionsOpen ? "dialog" : undefined}
                aria-label={sessionsOpen ? "Sessions drawer" : undefined}
                className={
                  sessionsOpen
                    ? "fixed inset-0 z-50 flex lg:static lg:z-auto lg:block"
                    : "hidden lg:block"
                }
              >
                {sessionsOpen ? (
                  <button
                    type="button"
                    aria-label="Close sessions"
                    onClick={() => setSessionsOpen(false)}
                    className="absolute inset-0 bg-black/60 lg:hidden"
                  />
                ) : null}
                <div className="relative w-[min(20rem,88vw)] overflow-y-auto bg-vp-surface lg:w-auto lg:bg-transparent">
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
                      onNewSession={() => openSession(createSessionId())}
                      onSelectSession={openSession}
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
                </div>
              </div>
              <div className="min-w-0 space-y-3">
                {panelLoads.transcript?.error ? (
                  <ErrorState
                    title={PANEL_LOAD_TITLES.transcript}
                    detail={panelLoads.transcript.error}
                    onRetry={() => void load("transcript")}
                  />
                ) : null}
                <StreamPanel
                  transcript={transcript}
                  stream={stream}
                  streaming={streaming}
                  streamingText={streamingText}
                  prompt={prompt}
                  online={online}
                  turnRunning={turnRunning}
                  regulatoryOn={regulatoryOn}
                  onPrompt={setPrompt}
                  onSubmit={(event) => void sendPrompt(event)}
                  onStop={() => void stopTurn()}
                />
              </div>
            </div>
          </>
        );
      case "approvals":
        if (approvals.length > 0) return approvalCard;
        return slot(
          "approvals",
          <EmptyState title="Nothing is waiting for you">
            When an agent needs permission, the request appears here and in every area.
          </EmptyState>
        );
      case "audit":
        return slot(
          "audit",
          <AuditPanel
            audit={audit}
            auditCheck={auditCheck}
            onVerify={() => void verifyAudit()}
            onRefresh={() => void refreshAudit()}
          />
        );
      case "improve":
        return slot(
          "improve",
          <>
            <ImproveBanner
              lockdown={integrityLockdown}
              promotions={improvePromotions}
              onRollback={confirmRollbackPromotion}
            />
            <ImprovePanel
              lockdownActive={integrityLockdown.active}
              evidence={improveEvidence}
              lessons={improveLessons}
              candidates={improveCandidates}
              promotions={improvePromotions}
              selectedCandidate={selectedCandidate}
              selectedPromotion={selectedPromotion}
              selectedEvidence={selectedEvidence}
              selectedLesson={selectedLesson}
              busy={improveBusy}
              onRefresh={() => void refreshImprove()}
              onSelectCandidate={(candidateId) => void inspectImproveCandidate(candidateId)}
              onSelectPromotion={(promotionId) => void inspectImprovePromotion(promotionId)}
              onSelectEvidence={(evidenceId) => void inspectImproveEvidence(evidenceId)}
              onSelectLesson={(lessonId) => void inspectImproveLesson(lessonId)}
              onApprove={(candidateId) => void approveImproveCandidate(candidateId)}
              onReject={(candidateId) => void rejectImproveCandidate(candidateId)}
              onRollback={(promotionId) => confirmRollbackPromotion(promotionId)}
            />
          </>
        );
      case "observability":
        return slot(
          "agents",
          <ObservabilityPanel
            spans={timelineSpans}
            summary={usageSummary}
            onRefresh={() => void load("agents")}
          />
        );
      case "snapshots":
        return slot(
          "snapshots",
          <SnapshotsPanel
            snapshots={snapshots}
            onRefresh={() => void refreshSnapshots()}
            onRestore={(id) => confirmRestoreSnapshot(id)}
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
            onCancel={(runId) => void cancelWorkflowRun(runId)}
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
            onStop={() => void stopPersistentRun()}
            onRollback={(round) => void rollbackPersistentRun(round)}
          />
        );
      case "subagents":
        return slot(
          "subagents",
          <SubagentsPanel
            subagents={subagents}
            onRefresh={() => void refreshSubagents()}
            onKill={(id) => void killSubagent(id)}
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
        return (
        <>
          {slot(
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
              onSelectInvalid={(skill) =>
                void loadSkillView(skill.name, skill.layer, true)
              }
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
          )}
          {slot(
            "indexes",
            <SignedIndexPanel
              keys={indexKeys}
              lastVerification={indexVerification}
              importedSkills={importedSkills}
              onRefresh={() => void load("indexes")}
            />
          )}
        </>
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
            onRefresh={() => void load("agents")}
          />
        );
      case "capabilities":
        return slot(
          "capabilities",
          <CapabilitiesPanel
            meta={meta}
            settings={settings}
            enabledCount={enabledCount}
            onToggle={(key, enabled) => void setCapability(key, { enabled })}
            onApproval={(key, approval) => void setCapability(key, { approval })}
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
            busy={providersBusy}
            onRefresh={() => void load("channels")}
            onRespondApproval={(id, approved) => void respondApproval(id, approved)}
          />
        );
      case "connection":
        return (
          <ConnectionPanel
            gateway={gateway}
            phase={connection.phase}
            version={version}
            onChangeGateway={signOut}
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
      <AppShell
        route={route}
        sessionId={sessionId}
        counts={counts}
        connection={connection}
        gateway={gateway}
        version={version}
        lockdown={integrityLockdown}
        approvals={approvals}
        regulatoryOn={regulatoryOn}
        regulatoryReady={settings !== null && online}
        onToggleRegulatory={() => void toggleRegulatory()}
        onOpenWizard={() => setWizardOpen(true)}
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
        {renderView()}
      </AppShell>
      {wizardOpen ? (
        <OnboardingWizard
          client={clientRef.current}
          settings={settings}
          providers={providers}
          presets={presets}
          approvals={approvals}
          onSettings={(next) => setSettings(next)}
          onSources={(next) => setSources(next)}
          onApproval={respondApproval}
          onClose={closeWizard}
        />
      ) : null}
      <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
      <ToastRegion toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
