import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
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
import {
  browserTokenStorage,
  clearLegacyLocalStorageToken,
  clearOperatorToken,
  readOperatorToken,
  writeOperatorToken,
} from "./tokenStorage.js";
import { resolveGatewayHttpBase } from "./gateway.js";
import type {
  ApprovalRecord,
  AuditShape,
  CapMeta,
  CapResult,
  ConsoleStatus,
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
import { ApprovalBanner } from "./components/ApprovalBanner.js";
import { AuditPanel } from "./components/AuditPanel.js";
import { CapabilitiesPanel } from "./components/CapabilitiesPanel.js";
import { ConnectionGate } from "./components/ConnectionGate.js";
import { ConsoleHeader } from "./components/ConsoleHeader.js";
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
import { IntegrityBanner } from "./components/IntegrityBanner.js";
import { LeftRail } from "./components/LeftRail.js";
import { Backdrop, HeroOrb, StatCard } from "./components/primitives.js";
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

export function App() {
  const [token, setToken] = useState<string>(() => {
    const storage = browserTokenStorage();
    return readOperatorToken({
      ...storage,
      search: window.location.search,
    });
  });
  const [tokenInput, setTokenInput] = useState(token);
  const [status, setStatus] = useState<ConsoleStatus>("idle");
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
  const [stream, setStream] = useState<StreamItem[]>([
    { id: streamSeq++, kind: "info", text: "Vanta Prime Operator Console ready." },
  ]);

  const [prompt, setPrompt] = useState("");
  const [turnRunning, setTurnRunning] = useState(false);
  const [auditCheck, setAuditCheck] = useState<string>("");
  const [sessionId, setSessionId] = useState<string>(() => readStoredSessionId());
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
  const [phase6Busy, setPhase6Busy] = useState(false);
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
  const [rail, setRail] = useState("capabilities");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardAutoChecked, setWizardAutoChecked] = useState(false);
  const [providers, setProviders] = useState<{
    activeId: string;
    entries: WizardProviderEntry[];
  } | null>(null);
  const [presets, setPresets] = useState<WizardPreset[]>([]);

  const clientRef = useRef<GatewayClient | null>(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  function pushStream(
    kind: StreamItem["kind"],
    text: string,
    chip?: VerdictChip
  ): void {
    setStream((prev) => [{ id: streamSeq++, kind, text, chip }, ...prev].slice(0, 200));
  }

  async function refreshSessions(): Promise<void> {
    try {
      const listed = await clientRef.current?.request<{ sessions: SessionSummary[] }>(
        "sessions.list"
      );
      if (listed) setSessions(listed.sessions);
    } catch {
      // ignore
    }
  }

  async function loadSessionTranscript(nextSessionId: string): Promise<void> {
    try {
      const page = await clientRef.current?.request<{
        entries: TranscriptEntry[];
      }>("sessions.get", { sessionId: nextSessionId });
      setTranscript(page?.entries ?? []);
    } catch (err: unknown) {
      setTranscript([]);
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to load session transcript"
      );
    }
  }

  async function activateSession(nextSessionId: string): Promise<void> {
    setSessionId(nextSessionId);
    persistSessionId(nextSessionId);
    setStreaming(false);
    setStreamingText("");
    setStream([
      { id: streamSeq++, kind: "info", text: "Vanta Prime Operator Console ready." },
    ]);
    await loadSessionTranscript(nextSessionId);
  }

  function startNewSession(): void {
    const next = createSessionId();
    setSessionId(next);
    persistSessionId(next);
    setTranscript([]);
    setStreaming(false);
    setStreamingText("");
    setSessionHits([]);
    setStream([
      { id: streamSeq++, kind: "info", text: "Vanta Prime Operator Console ready." },
    ]);
  }

  useEffect(() => {
    if (!token) return;
    const configured = import.meta.env.VITE_VANTA_GATEWAY as string | undefined;
    // The UI smoke test injects this port before load so it can bind a free port.
    const injectedPort = (
      window as typeof window & { __VANTA_GATEWAY_PORT__?: unknown }
    ).__VANTA_GATEWAY_PORT__;
    const gatewayPort =
      typeof injectedPort === "number" &&
      Number.isInteger(injectedPort) &&
      injectedPort > 0 &&
      injectedPort < 65536
        ? injectedPort
        : null;
    const hostname = window.location.hostname || "127.0.0.1";
    const httpBase = resolveGatewayHttpBase({
      hostname,
      injectedPort: gatewayPort,
      configured,
    });
    const client = new GatewayClient(httpBase, token);
    clientRef.current = client;
    setStatus("connecting");

    client.onEvent((event, params) => {
      if (event === "settingsChanged" && params.settings) {
        setSettings(params.settings as SettingsShape);
        void refreshProviders();
      }
      if (event === "sourcesChanged" && Array.isArray(params.sources)) {
        setSources(params.sources as SourceShape[]);
      }
      if (event === "cronChanged" && Array.isArray(params.jobs)) {
        setJobs(params.jobs as CronShape[]);
      }
      if (event === "cron.delivery") {
        pushStream(
          "delivery",
          `Scheduled delivery [${String(params.channel ?? "")}]: ${String(params.message ?? "")}`
        );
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
        pushStream(
          "info",
          `Restored snapshot ${String(params.snapshotId ?? "")} for ${String(params.path ?? "")}.`
        );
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
          pushStream(
            "error",
            `INTEGRITY LOCKDOWN: ${typeof next.reason === "string" ? next.reason : "Integrity verification failed"}`
          );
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
        void refreshImprove();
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

    client
      .connect()
      .then(async () => {
        setStatus("online");
        const [caps, st, src, aud, cron, pending, snaps, kids, integrity, listed, posture, listedSessions, listedSkills, listedPluginUi, listedPersistent] =
          await Promise.all([
            client.request<CapMeta[]>("policy.capabilities"),
            client.request<SettingsShape>("settings.get"),
            client.request<{ sources: SourceShape[] }>("sources.list"),
            client.request<{ events: AuditShape[] }>("audit.tail", { limit: 50 }),
            client.request<{ jobs: CronShape[] }>("cron.list"),
            client.request<{ approvals: ApprovalRecord[] }>("approval.list"),
            client.request<{ snapshots: SnapshotShape[] }>("snapshot.list"),
            client.request<{ subagents: SubagentShape[] }>("subagent.list"),
            client.request<IntegrityStatusShape>("integrity.status"),
            client.request<{ activeId: string; entries: WizardProviderEntry[] }>(
              "providers.list"
            ),
            client.request<{ presets: WizardPreset[] }>("policy.posturePresets"),
            client.request<{ sessions: SessionSummary[] }>("sessions.list"),
            client.request<SkillDiscoveryShape>("skills.list"),
            client.request<{ panels: PluginUiPanelShape[] }>("plugins.ui.list"),
            client.request<PersistentRunShape>("persistent.status", {
              sessionId: sessionIdRef.current,
            }).catch(() => null),
          ]);
        setMeta(caps);
        setSettings(st);
        setSources(src.sources);
        setAudit(aud.events);
        setJobs(cron.jobs);
        setApprovals(pending.approvals);
        setSnapshots(snaps.snapshots);
        setSubagents(kids.subagents);
        setProviders(listed);
        setPresets(posture.presets);
        setSessions(listedSessions.sessions);
        setSkills(listedSkills.skills ?? []);
        setInvalidSkills(listedSkills.invalidSkills ?? []);
        await loadPluginPanels(client, listedPluginUi.panels ?? []);
        if (listedPersistent && listedPersistent.runId) {
          setPersistentRun(listedPersistent);
        }
        persistSessionId(sessionIdRef.current);
        await refreshImprove();
        await refreshWorkflowsVcs();
        await refreshPhase6();
        await refreshPhase7();
        try {
          const page = await client.request<{ entries: TranscriptEntry[] }>(
            "sessions.get",
            { sessionId: sessionIdRef.current }
          );
          setTranscript(page.entries ?? []);
        } catch {
          setTranscript([]);
        }
        if (integrity?.lockdown) setIntegrityLockdown(integrity.lockdown);
      })
      .catch((err: unknown) => {
        setStatus("offline");
        pushStream(
          "error",
          err instanceof Error ? err.message : "Unable to connect to the gateway"
        );
      });

    return () => {
      clientRef.current?.close();
      clientRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    if (status !== "online" || !settings || wizardAutoChecked) return;
    setWizardAutoChecked(true);
    if (!isWizardDismissed() && needsProviderOnboarding(settings)) {
      setWizardOpen(true);
    }
  }, [status, settings, wizardAutoChecked]);

  function closeWizard(completed: boolean): void {
    markWizardDismissed();
    setWizardOpen(false);
    if (completed) {
      pushStream("info", "Setup wizard completed.");
    }
    void refreshAudit();
    void refreshProviders();
  }

  async function refreshProviders(): Promise<void> {
    try {
      const listed = await clientRef.current?.request<{
        activeId: string;
        entries: WizardProviderEntry[];
      }>("providers.list");
      if (listed) setProviders(listed);
    } catch {
      // ignore
    }
  }

  async function refreshImprove(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    try {
      const [evidence, lessons, candidates, promotions] = await Promise.all([
        client.request<{ evidence: ImproveEvidenceRow[] }>("evidence.list"),
        client.request<{ lessons: ImproveLessonRecord[] }>("improve.lessons.list"),
        client.request<{ candidates: ImproveCandidateRecord[] }>("improve.candidates.list"),
        client.request<{ promotions: ImprovePromotionRecord[] }>("improve.promotions.list"),
      ]);
      setImproveEvidence(evidence.evidence ?? []);
      setImproveLessons(lessons.lessons ?? []);
      setImproveCandidates(candidates.candidates ?? []);
      setImprovePromotions(promotions.promotions ?? []);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to refresh improve views"
      );
    }
  }

  async function refreshWorkflowsVcs(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    try {
      const [discovered, listedRuns] = await Promise.all([
        client.request<{ workflows: DiscoveredWorkflowShape[] }>("workflows.discover"),
        client.request<{ runs: WorkflowRunShape[] }>("workflows.listRuns"),
      ]);
      setDiscoveredWorkflows(discovered.workflows ?? []);
      setWorkflowRuns(listedRuns.runs ?? []);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to refresh workflows"
      );
    }
    try {
      const listed = await client.request<{ worktrees: WorktreeShape[] }>("vcs.worktree.list");
      setWorktrees(listed.worktrees ?? []);
      setWorktreeError("");
    } catch (err: unknown) {
      setWorktrees([]);
      setWorktreeError(
        err instanceof Error
          ? err.message
          : "Unable to list worktrees. Enable vcs.local to inspect isolated run worktrees."
      );
    }
  }

  async function refreshPhase6(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    try {
      const [listed, roles, artifactPage, channelPage, receiptPage, history, delivery] =
        await Promise.all([
          client.request<ProviderCatalog>("providers.list"),
          client.request<{
            roles: ProviderCatalog["roles"];
          }>("providers.roles"),
          client.request<{ artifacts: ArtifactListItem[] }>("artifacts.list"),
          client.request<{ channels: ChannelView[] }>("channels.list"),
          client.request<{ receipts: ChannelReceiptView[] }>("channels.receipts"),
          client.request<{ runs: SchedulerRunView[] }>("scheduler.history"),
          client.request<{ receipts: SchedulerReceiptView[] }>("scheduler.receipts"),
        ]);
      setProviderCatalog({
        ...listed,
        roles: roles.roles,
      });
      setArtifacts(artifactPage.artifacts ?? []);
      setChannels(channelPage.channels ?? []);
      setChannelReceipts(receiptPage.receipts ?? []);
      setSchedulerRuns(history.runs ?? []);
      setSchedulerReceipts(delivery.receipts ?? []);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to refresh providers and channels"
      );
    }
  }

  async function refreshPhase7(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    try {
      const [listedAgents, listedRoutes, listedMessages, listedKeys, listedImported, listedSpans, summary] =
        await Promise.all([
          client.request<{ agents: AgentProfileView[] }>("agents.list"),
          client.request<{ rules: RoutingRuleView[] }>("agents.routes.list"),
          client.request<{ messages: AgentMessageView[] }>("agents.messages.list"),
          client.request<{
            keys: TrustedIndexKeyView[];
            lastVerification: IndexVerificationView | null;
          }>("index.keys.list"),
          client.request<{ skills: ImportedSkillView[] }>("skills.imported"),
          client.request<{ spans: TimelineSpanView[] }>("observability.timeline.list"),
          client.request<UsageSummaryView>("observability.usage.summary"),
        ]);
      setAgentProfiles(listedAgents.agents ?? []);
      setRoutingRules(listedRoutes.rules ?? []);
      setAgentMessages(listedMessages.messages ?? []);
      setIndexKeys(listedKeys.keys ?? []);
      setIndexVerification(listedKeys.lastVerification ?? null);
      setImportedSkills(listedImported.skills ?? []);
      setTimelineSpans(listedSpans.spans ?? []);
      setUsageSummary(summary);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to refresh Phase 7 views"
      );
    }
  }

  async function checkProviderHealth(): Promise<void> {
    const client = clientRef.current;
    if (!client) return;
    setPhase6Busy(true);
    try {
      const health = await client.request<{ results: ProviderHealthShape[] }>(
        "providers.health"
      );
      setProviderHealth(health.results ?? []);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Provider health check failed"
      );
    } finally {
      setPhase6Busy(false);
    }
  }

  async function inspectArtifact(artifactId: string): Promise<void> {
    try {
      const detail = await clientRef.current?.request<ArtifactDetail>("artifacts.get", {
        artifactId,
      });
      if (detail) setSelectedArtifact(detail);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to load artifact provenance"
      );
    }
  }

  async function refreshSubagents(): Promise<void> {
    try {
      const listed = await clientRef.current?.request<{ subagents: SubagentShape[] }>(
        "subagent.list"
      );
      if (listed) setSubagents(listed.subagents);
    } catch {
      // ignore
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
      pushStream("info", `Kill requested for subagent ${id}.`);
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Subagent kill failed");
    }
  }

  async function killAllSubagents(): Promise<void> {
    try {
      await clientRef.current?.request("subagent.killAll", {
        reason: "operator kill switch",
      });
      await refreshSubagents();
      pushStream("info", "Kill requested for all active subagents.");
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Subagent kill-all failed");
    }
  }

  async function loadPluginPanels(
    client: GatewayClient,
    listed: PluginUiPanelShape[]
  ): Promise<void> {
    const contents: PluginUiPanelContentShape[] = [];
    for (const panel of listed) {
      try {
        const fetched = await client.request<{ panel: PluginUiPanelContentShape }>(
          "plugins.ui.get",
          { pluginId: panel.pluginId, panelId: panel.id }
        );
        if (fetched?.panel) contents.push(fetched.panel);
      } catch {
        // Skip panels that fail confinement checks.
      }
    }
    setPluginPanels(contents);
  }

  async function refreshPluginPanels(): Promise<void> {
    try {
      const listed = await clientRef.current?.request<{ panels: PluginUiPanelShape[] }>(
        "plugins.ui.list"
      );
      if (listed && clientRef.current) {
        await loadPluginPanels(clientRef.current, listed.panels ?? []);
      }
    } catch {
      // ignore
    }
  }

  async function refreshSkills(): Promise<void> {
    try {
      const listed = await clientRef.current?.request<SkillDiscoveryShape>("skills.list");
      if (listed) {
        setSkills(listed.skills ?? []);
        setInvalidSkills(listed.invalidSkills ?? []);
      }
    } catch {
      // ignore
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
      pushStream("error", err instanceof Error ? err.message : "Unable to load skill");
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
        pushStream("info", `Saved skill ${name}.`);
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
        pushStream(
          "block",
          `Skill save blocked: ${result.code ?? "DENIED"} — ${result.blockedReason ?? "policy or validation refused the write"}`
        );
      }
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : "Skill save failed";
      setSkillSaveResult({ saved: false, blockedReason: reason });
      pushStream("error", reason);
    } finally {
      setSkillSaving(false);
    }
  }

  async function refreshSnapshots(): Promise<void> {
    try {
      const listed = await clientRef.current?.request<{ snapshots: SnapshotShape[] }>(
        "snapshot.list"
      );
      if (listed) setSnapshots(listed.snapshots);
    } catch {
      // ignore
    }
  }

  async function restoreSnapshot(snapshotId: string): Promise<void> {
    try {
      const result = await clientRef.current?.request<RestoreResult>(
        "snapshot.restore",
        { snapshotId }
      );
      if (!result) return;
      if (result.restored) {
        pushStream("info", `Restored ${result.path ?? snapshotId}.`);
      } else {
        pushStream(
          "block",
          `Restore refused: ${result.code ?? "ROLLBACK_REFUSED"} — ${result.reason ?? "integrity check failed"}`
        );
      }
      await refreshSnapshots();
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Snapshot restore failed");
    }
  }

  async function refreshAudit(): Promise<void> {
    try {
      const aud = await clientRef.current?.request<{ events: AuditShape[] }>(
        "audit.tail",
        { limit: 50 }
      );
      if (aud) setAudit(aud.events);
    } catch {
      // ignore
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
      pushStream("error", err instanceof Error ? err.message : "Capability update failed");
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
      pushStream("info", `Regulatory Mode ${next ? "ACTIVE (validated sources only)" : "OFF"}.`);
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Regulatory toggle failed");
    }
  }

  async function sendPrompt(e: FormEvent): Promise<void> {
    e.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    setPrompt("");
    setTurnRunning(true);
    setStreaming(true);
    setStreamingText("");
    setTranscript((prev) => [
      ...prev,
      {
        sessionId,
        role: "user",
        content: text,
        timestamp: new Date().toISOString(),
      },
    ]);
    pushStream("info", `You: ${text}`);
    try {
      const res = await clientRef.current?.request<PromptResult>("agent.prompt", {
        sessionId,
        prompt: text,
      });
      if (res) {
        if (res.cancelled || res.stopReason === "cancelled") {
          pushStream("info", res.output || "Turn cancelled.");
        } else {
          pushStream("reply", res.output || "(empty response)");
        }
        for (const blocked of res.blockedTools ?? []) {
          pushStream("block", `Blocked ${blocked.toolName}: ${blocked.code} — ${blocked.reason}`);
        }
      }
      await loadSessionTranscript(sessionId);
      await refreshSessions();
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Prompt failed");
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
      pushStream("error", err instanceof Error ? err.message : "Persistent start failed");
    }
  }

  async function pausePersistentRun(): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.pause", {
        sessionId,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Persistent pause failed");
    }
  }

  async function resumePersistentRun(): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.resume", {
        sessionId,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Persistent resume failed");
    }
  }

  async function stopPersistentRun(): Promise<void> {
    try {
      const run = await clientRef.current?.request<PersistentRunShape>("persistent.stop", {
        sessionId,
      });
      if (run) setPersistentRun(run);
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Persistent stop failed");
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
      pushStream("error", err instanceof Error ? err.message : "Persistent rollback failed");
    }
  }

  async function stopTurn(): Promise<void> {
    try {
      const res = await clientRef.current?.request<{
        cancelled: boolean;
        sessionId: string;
      }>("agent.cancel", { sessionId });
      if (res && !res.cancelled) {
        pushStream("info", "No active turn to cancel.");
      }
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Cancel failed");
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
        pushStream(
          "info",
          `Ingested ${res.source.id} "${res.source.title}" (${res.chunkCount} chunks, sha256 ${res.source.sha256.slice(0, 12)}…).`
        );
        setSrcTitle("");
        setSrcText("");
        setSrcUri("");
      }
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Source ingest failed");
    }
  }

  async function removeSource(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<{ sources: SourceShape[] }>(
        "sources.remove",
        { id }
      );
      if (res) setSources(res.sources);
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Source removal failed");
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
        pushStream("info", `Cron job "${cronName}" created (${cronExpr}).`);
        setCronName("");
        setCronPrompt("");
        const list = await clientRef.current?.request<{ jobs: CronShape[] }>("cron.list");
        if (list) setJobs(list.jobs);
      } else {
        pushStream("error", res?.blockedReason ?? "Cron job was not created");
      }
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Cron creation failed");
    }
  }

  async function triggerCron(id: string): Promise<void> {
    try {
      const res = await clientRef.current?.request<TriggerResult>("cron.trigger", { id });
      if (res) {
        pushStream(
          res.delivered ? "delivery" : "block",
          `Cron ${id}: executed=${String(res.executed)} delivered=${String(res.delivered)}${res.blockedReason ? ` — ${res.blockedReason}` : ""}`
        );
        if (res.output) pushStream("reply", res.output);
      }
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Cron trigger failed");
    }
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
        if (!res.deleted && res.blockedReason) {
          pushStream("block", `Cron delete blocked: ${res.blockedReason}`);
        }
      }
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Cron delete failed");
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
          pushStream("block", `Cron update blocked: ${res.blockedReason}`);
        }
      }
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Cron update failed");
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
        pushStream("info", `Approval ${res.approval.status}: ${res.approval.toolName}`);
      }
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Approval failed");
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
      pushStream(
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
      pushStream(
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
      pushStream(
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
      pushStream(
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
      pushStream("info", `Approved candidate ${candidateId} into shadow mode.`);
      await refreshImprove();
      await inspectImproveCandidate(candidateId);
    } catch (err: unknown) {
      pushStream(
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
      pushStream("info", `Rejected candidate ${candidateId}.`);
      await refreshImprove();
      await inspectImproveCandidate(candidateId);
    } catch (err: unknown) {
      pushStream(
        "error",
        err instanceof Error ? err.message : "Candidate reject failed"
      );
    } finally {
      setImproveBusy(false);
    }
  }

  async function rollbackImprovePromotion(promotionId: string): Promise<void> {
    setImproveBusy(true);
    try {
      await clientRef.current?.request("improve.promotions.rollback", {
        promotionId,
        reason: "manual operator rollback",
        requestedBy: "operator",
      });
      pushStream("info", `Rolled back promotion ${promotionId}.`);
      await refreshImprove();
      await inspectImprovePromotion(promotionId);
    } catch (err: unknown) {
      pushStream(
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
      pushStream(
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
      pushStream(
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
        pushStream("info", `Workflow run ${run.runId} ${run.state}.`);
      }
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Workflow run failed");
    } finally {
      setWorkflowsBusy(false);
    }
  }

  async function cancelWorkflowRun(runId: string): Promise<void> {
    setWorkflowsBusy(true);
    try {
      await clientRef.current?.request("workflows.cancel", { runId });
      pushStream("info", `Cancelled workflow run ${runId}.`);
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      pushStream(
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
      pushStream(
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
      pushStream(
        "error",
        err instanceof Error ? err.message : "Unable to inspect worktree diff"
      );
    } finally {
      setWorkflowsBusy(false);
    }
  }

  async function removeWorktree(runId: string): Promise<void> {
    setWorkflowsBusy(true);
    try {
      await clientRef.current?.request("vcs.worktree.remove", { runId });
      pushStream("info", `Removed worktree ${runId}.`);
      if (selectedWorktreeRunId === runId) {
        setSelectedWorktreeRunId("");
        setWorktreeDiff(null);
      }
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      pushStream(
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
      pushStream("info", `Remote push completed for ${runId}.`);
      await refreshWorkflowsVcs();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Remote push failed";
      setVcsPushNotice(message);
      pushStream("error", message);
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

  function navigateSection(id: string): void {
    setRail(id);
    const target = document.getElementById(id);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (!token) {
    return (
      <ConnectionGate
        tokenInput={tokenInput}
        onTokenInput={setTokenInput}
        onSubmit={(value) => {
          const storage = browserTokenStorage();
          writeOperatorToken(storage.session, value);
          clearLegacyLocalStorageToken(storage.local);
          setToken(value);
        }}
      />
    );
  }

  const enabledCount = meta.filter(
    (cap) => settings?.capabilities[cap.key]?.enabled
  ).length;
  const regulatoryOn = !!settings?.regulatory.enabled;
  const online = status === "online";

  return (
    <div className="relative min-h-screen overflow-x-clip bg-vp-void text-vp-text">
      <Backdrop />
      <div className="relative z-10 flex min-h-screen">
        <LeftRail
          active={rail}
          status={status}
          badges={{
            approvals: approvals.length,
            capabilities: enabledCount,
            sessions: sessions.length,
          }}
          mobileOpen={mobileNavOpen}
          onNavigate={navigateSection}
          onCloseMobile={() => setMobileNavOpen(false)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <IntegrityBanner lockdown={integrityLockdown} />
          <div className="mx-auto w-full max-w-[1640px] px-4 pt-3 sm:px-6">
            <ImproveBanner
              lockdown={integrityLockdown}
              promotions={improvePromotions}
              onRollback={(promotionId) => void rollbackImprovePromotion(promotionId)}
            />
          </div>
          <ConsoleHeader
            status={status}
            regulatoryOn={regulatoryOn}
            onToggleRegulatory={() => void toggleRegulatory()}
            onOpenWizard={() => setWizardOpen(true)}
            onSignOut={() => {
              clearOperatorToken(browserTokenStorage());
              clientRef.current?.close();
              clientRef.current = null;
              setToken("");
              setTokenInput("");
            }}
            onOpenNav={() => setMobileNavOpen(true)}
          />

          <main className="mx-auto w-full max-w-[1640px] flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
            <ApprovalBanner
              approvals={approvals}
              onRespond={(id, approved) => void respondApproval(id, approved)}
            />

            <section className="vp-panel vp-panel-electric vp-panel-top-line relative overflow-hidden rounded-3xl p-6 sm:p-8">
              <div className="pointer-events-none absolute inset-y-0 right-0 w-1/2 bg-[radial-gradient(circle_at_72%_42%,rgba(0,210,255,0.12),transparent_62%)]" />
              <div className="relative z-10 flex flex-col gap-8 lg:flex-row lg:items-center lg:justify-between">
                <div className="max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.24em] text-vp-electric">
                    <span>SMF Works</span>
                    <span className="text-vp-border">/</span>
                    <span className="text-vp-muted">Operator Console</span>
                  </div>
                  <h2 className="mt-4 text-3xl font-semibold tracking-[-0.035em] text-vp-text sm:text-4xl">
                    The control plane for{" "}
                    <span className="bg-gradient-to-r from-vp-electric via-[#78e7ff] to-vp-deep bg-clip-text text-transparent">
                      autonomous agents
                    </span>
                    .
                  </h2>
                  <p className="mt-3 max-w-xl text-sm leading-6 text-vp-muted">
                    Local-first and secure by default. Every tool call is
                    policy-gated, every action is written to a verifiable audit
                    chain, and nothing runs without an explicit capability
                    grant.
                  </p>
                  <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <StatCard
                      label="Capabilities online"
                      value={`${enabledCount}/${meta.length}`}
                      tone="electric"
                    />
                    <StatCard
                      label="Validated sources"
                      value={String(sources.length)}
                      tone="verified"
                    />
                    <StatCard
                      label="Scheduled jobs"
                      value={String(jobs.length)}
                      tone="muted"
                    />
                    <StatCard
                      label="Audit events"
                      value={String(audit.length)}
                      tone="muted"
                    />
                  </div>
                </div>
                <HeroOrb />
              </div>
            </section>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <div className="xl:col-span-12">
                <CapabilitiesPanel
                  meta={meta}
                  settings={settings}
                  enabledCount={enabledCount}
                  onToggle={(key, enabled) => void setCapability(key, { enabled })}
                  onApproval={(key, approval) => void setCapability(key, { approval })}
                />
              </div>

              <div className="flex flex-col gap-5 xl:col-span-7">
                <SessionsPanel
                  sessions={sessions}
                  activeSessionId={sessionId}
                  searchQuery={sessionSearch}
                  searchHits={sessionHits}
                  searching={sessionSearching}
                  disabled={!online}
                  onNewSession={() => startNewSession()}
                  onSelectSession={(next) => void activateSession(next)}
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
                        pushStream(
                          "error",
                          err instanceof Error ? err.message : "Session search failed"
                        );
                      } finally {
                        setSessionSearching(false);
                      }
                    })();
                  }}
                />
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

              <div className="xl:col-span-12">
                <PluginPanels
                  panels={pluginPanels}
                  client={clientRef.current}
                  onRefresh={() => void refreshPluginPanels()}
                />
              </div>

              <div className="xl:col-span-12">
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
                  onOpenSnapshots={() => navigateSection("snapshots")}
                />
              </div>

              <div className="xl:col-span-5">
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
                  onRemove={(id) => void removeSource(id)}
                />
              </div>

              <div className="xl:col-span-12">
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
              </div>

              <div className="xl:col-span-12">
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
                  onDelete={(id) => void deleteCron(id)}
                />
              </div>
            </div>

            <SubagentsPanel
              subagents={subagents}
              onRefresh={() => void refreshSubagents()}
              onKill={(id) => void killSubagent(id)}
              onKillAll={() => void killAllSubagents()}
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
              onRollback={(promotionId) => void rollbackImprovePromotion(promotionId)}
            />

            <ProvidersMediaPanel
              catalog={providerCatalog}
              health={providerHealth}
              artifacts={artifacts}
              selectedArtifact={selectedArtifact}
              busy={phase6Busy}
              onRefresh={() => void refreshPhase6()}
              onCheckHealth={() => void checkProviderHealth()}
              onSelectArtifact={(artifactId) => void inspectArtifact(artifactId)}
            />

            <ExternalChannelsPanel
              channels={channels}
              receipts={channelReceipts}
              approvals={approvals}
              busy={phase6Busy}
              onRefresh={() => void refreshPhase6()}
              onRespondApproval={(id, approved) => void respondApproval(id, approved)}
            />

            <SchedulerHistoryPanel
              jobs={jobs}
              runs={schedulerRuns}
              receipts={schedulerReceipts}
              onRefresh={() => void refreshPhase6()}
            />

            <AgentsRoutingPanel
              agents={agentProfiles}
              routes={routingRules}
              messages={agentMessages}
              onRefresh={() => void refreshPhase7()}
            />

            <SignedIndexPanel
              keys={indexKeys}
              lastVerification={indexVerification}
              importedSkills={importedSkills}
              onRefresh={() => void refreshPhase7()}
            />

            <ObservabilityPanel
              spans={timelineSpans}
              summary={usageSummary}
              onRefresh={() => void refreshPhase7()}
            />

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
              onRemoveWorktree={(runId) => void removeWorktree(runId)}
              onRemotePush={(runId) => void requestRemotePush(runId)}
            />

            <SnapshotsPanel
              snapshots={snapshots}
              onRefresh={() => void refreshSnapshots()}
              onRestore={(id) => void restoreSnapshot(id)}
            />

            <AuditPanel
              audit={audit}
              auditCheck={auditCheck}
              onVerify={() => void verifyAudit()}
              onRefresh={() => void refreshAudit()}
            />
          </main>

          <footer className="border-t border-vp-border/60 px-6 py-4 text-center font-mono text-[9px] uppercase tracking-[0.18em] text-vp-muted/60">
            Vanta Prime 0.1.0 · MIT · SMF Works · local-first
          </footer>
        </div>
      </div>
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
    </div>
  );
}
