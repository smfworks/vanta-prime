import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { GatewayClient } from "./gateway.js";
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
  ACTIVE_SESSION_STORAGE_KEY,
  SessionsPanel,
  createSessionId,
  type SessionSearchHit,
  type SessionSummary,
} from "./SessionsPanel.js";

interface CapMeta {
  key: string;
  label: string;
  description: string;
  risk: "low" | "medium" | "high";
  defaultApproval: "ask" | "allow";
}

interface CapState {
  enabled: boolean;
  approval: "ask" | "allow";
}

interface SettingsShape {
  capabilities: Record<string, CapState>;
  regulatory: { enabled: boolean; validatedSources: unknown[] };
  providers?: {
    activeId?: string;
    entries?: WizardProviderEntry[];
  };
}

interface SourceShape {
  id: string;
  title: string;
  uri: string;
  version: string;
  sha256: string;
  approvedBy: string;
  approvedAt: string;
}

interface AuditShape {
  id: number;
  timestamp: string;
  toolName: string;
  hookId: string;
  outcome: string;
  code?: string;
  reason?: string;
}

interface CronShape {
  id: string;
  name: string;
  cronExpr: string;
  timezone: string;
  prompt: string;
  regulatoryMode: boolean;
  targetChannel: string;
  enabled: boolean;
  lastRunAt?: string;
}

type VerdictChip = "PASS" | "REPAIRED" | "FAIL" | "POST-CHECK FAIL";

interface StreamItem {
  id: number;
  kind: "info" | "reply" | "block" | "delivery" | "error" | "verdict";
  text: string;
  chip?: VerdictChip;
}

interface PromptResult {
  output: string;
  regulatoryPassed?: boolean;
  blockedTools?: Array<{ toolName: string; code: string; reason: string }>;
  cancelled?: boolean;
  stopReason?: string;
}

interface TranscriptEntry {
  sessionId: string;
  role: "user" | "assistant" | "tool";
  content: string;
  timestamp: string;
  toolName?: string;
  verdict?: string;
}

function readStoredSessionId(): string {
  try {
    const stored = window.localStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
    if (stored && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(stored) && !stored.includes("..")) {
      return stored;
    }
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
  return createSessionId();
}

function persistSessionId(sessionId: string): void {
  try {
    window.localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, sessionId);
  } catch {
    // ignore
  }
}

interface CapResult {
  settings?: SettingsShape;
  effectiveMode?: string;
}

interface IngestResult {
  source: SourceShape;
  chunkCount: number;
  sources: SourceShape[];
}

interface CronCreateResult {
  created: boolean;
  blockedReason?: string;
  job?: CronShape;
}

interface TriggerResult {
  executed: boolean;
  delivered: boolean;
  output?: string;
  blockedReason?: string;
}

interface SnapshotShape {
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

interface RestoreResult {
  restored: boolean;
  snapshotId?: string;
  path?: string;
  code?: string;
  reason?: string;
}

interface SubagentShape {
  id: string;
  role: "worker" | "defender";
  status: "running" | "completed" | "killed" | "failed";
  backend: "local" | "docker" | "ssh";
  capabilities: string[];
  createdAt: string;
  killedAt?: string;
  terminationVerified?: boolean;
  task: string;
}

interface ApprovalRecord {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
  agentId?: string;
  sessionId?: string;
  backend?: string;
  source?: string;
  status?: string;
  createdAt?: string;
  expiresAt?: string;
  diffPreview?: string;
}

interface IntegrityLockdownShape {
  active: boolean;
  reason: string;
  detectedAt: string;
  auditBrokenAtId?: number;
  badSourceIds?: string[];
}

interface IntegrityStatusShape {
  ok: boolean;
  lockdown: IntegrityLockdownShape;
  auditChainValid: boolean;
  sourcesValid: boolean;
  brokenAtId: number | null;
  badSourceIds: string[];
}

const RISK_STYLES: Record<string, string> = {
  low: "border-vp-verified/50 text-vp-verified",
  medium: "border-vp-warn/60 text-vp-warn",
  high: "border-vp-block/60 text-vp-block",
};

let streamSeq = 1;

export function App() {
  const [token, setToken] = useState<string>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("token");
    if (fromUrl) {
      window.localStorage.setItem("vp_gateway_token", fromUrl);
      return fromUrl;
    }
    return window.localStorage.getItem("vp_gateway_token") ?? "";
  });
  const [tokenInput, setTokenInput] = useState(token);
  const [status, setStatus] = useState<"idle" | "connecting" | "online" | "offline">("idle");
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

  const [cronName, setCronName] = useState("");
  const [cronExpr, setCronExpr] = useState("0 2 * * *");
  const [cronPrompt, setCronPrompt] = useState("");
  const [cronRegulatory, setCronRegulatory] = useState(false);
  const [cronChannel, setCronChannel] = useState("web");
  const [rail, setRail] = useState("capabilities");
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
  const railClass = (id: string) =>
    `flex h-10 w-10 items-center justify-center rounded-xl transition ${
      rail === id
        ? "border border-vp-electric/40 bg-vp-electric/10 text-vp-electric shadow-[0_0_24px_rgba(0,210,255,0.18)]"
        : "vp-button-ghost"
    }`;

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
    const base = `ws://${window.location.hostname || "127.0.0.1"}`;
    const url =
      gatewayPort !== null
        ? `${base}:${gatewayPort}/?token=${encodeURIComponent(token)}`
        : configured ?? `${base}:4110/?token=${encodeURIComponent(token)}`;
    const client = new GatewayClient(url);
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
      if (event === "subagent.spawned" || event === "subagent.completed" || event === "subagent.killed") {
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
      if (event === "agent.cancelled") {
        const cancelledSession =
          typeof params.sessionId === "string" ? params.sessionId : "";
        if (!cancelledSession || cancelledSession === sessionIdRef.current) {
          setStreaming(false);
        }
      }
      if (event === "agent.verdict") {
        const status = String(params.status ?? "");
        const toolName = String(params.toolName ?? "tool");
        const reasons = Array.isArray(params.reasons)
          ? params.reasons.filter((item): item is string => typeof item === "string")
          : [];
        const chip: VerdictChip =
          status === "repaired"
            ? "REPAIRED"
            : status === "post_check_fail"
              ? "POST-CHECK FAIL"
              : status === "pass"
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
        const [caps, st, src, aud, cron, pending, snaps, kids, integrity, listed, posture, listedSessions] =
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
        persistSessionId(sessionIdRef.current);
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

  if (!token) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-vp-void p-5 text-vp-text">
        <Backdrop />
        <div className="relative z-10 w-full max-w-md">
          <div className="mb-8 flex flex-col items-center text-center">
            <div className="relative mb-5">
              <div className="vp-hero-halo absolute -inset-6 rounded-full" />
              <div className="vp-orb-sm relative h-14 w-14 rounded-full" />
            </div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.32em] text-vp-electric">
              SMF Works
            </div>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">
              Vanta{" "}
              <span className="bg-gradient-to-r from-vp-electric to-vp-deep bg-clip-text text-transparent">
                Prime
              </span>
            </h1>
            <p className="mt-2 max-w-sm text-sm leading-6 text-vp-muted">
              Local-first agent operations, sealed behind a bearer token.
            </p>
          </div>

          <form
            className="vp-panel vp-panel-electric vp-panel-top-line rounded-2xl p-6"
            onSubmit={(e) => {
              e.preventDefault();
              const value = tokenInput.trim();
              window.localStorage.setItem("vp_gateway_token", value);
              setToken(value);
            }}
          >
            <div className="mb-5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-vp-electric/30 bg-vp-electric/10 text-vp-electric">
                  <IconLock />
                </span>
                <div>
                  <div className="text-sm font-semibold">Connect to gateway</div>
                  <div className="font-mono text-[10px] text-vp-muted">127.0.0.1:4110</div>
                </div>
              </div>
              <span className="rounded-full border border-vp-border bg-vp-void/60 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                local
              </span>
            </div>

            <label
              className="block text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted"
              htmlFor="gateway-token"
            >
              Gateway bearer token
            </label>
            <div className="relative mt-2">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-vp-muted/60">
                <IconKey />
              </span>
              <input
                id="gateway-token"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste gateway token"
                className="vp-control w-full rounded-xl py-3 pl-10 pr-3 text-sm"
              />
            </div>
            <p className="mt-3 text-xs leading-5 text-vp-muted">
              Read it from{" "}
              <code className="rounded bg-vp-void px-1.5 py-0.5 font-mono text-[11px] text-vp-electric">
                workspace/.gateway-token
              </code>{" "}
              or set{" "}
              <code className="rounded bg-vp-void px-1.5 py-0.5 font-mono text-[11px] text-vp-muted">
                VANTA_GATEWAY_TOKEN
              </code>
              {"."}
            </p>
            <button
              type="submit"
              disabled={!tokenInput.trim()}
              className="vp-button-primary mt-5 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold disabled:cursor-not-allowed"
            >
              Open console <IconArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="mt-6 flex items-center justify-center gap-4 text-[10px] font-mono uppercase tracking-[0.16em] text-vp-muted/70">
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-vp-verified" /> local-first
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-vp-electric" /> secure
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-vp-warn" /> auditable
            </span>
          </div>
        </div>
      </div>
    );
  }

  const enabledCount = meta.filter(
    (cap) => settings?.capabilities[cap.key]?.enabled
  ).length;
  const regulatoryOn = !!settings?.regulatory.enabled;
  const online = status === "online";
  const statusLabel =
    status === "online"
      ? "gateway online"
      : status === "connecting"
        ? "connecting"
        : status === "offline"
          ? "gateway offline"
          : "idle";

  return (
    <div className="relative min-h-screen overflow-x-clip bg-vp-void text-vp-text">
      <Backdrop />
      <div className="relative z-10 flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-20 shrink-0 flex-col items-center justify-between border-r border-vp-border/70 bg-vp-surface/45 px-2 py-5 backdrop-blur-2xl lg:flex">
          <div className="flex flex-col items-center gap-8">
            <div className="flex flex-col items-center gap-2">
              <div className="vp-orb-sm h-9 w-9 rounded-full" />
              <span className="font-mono text-[9px] font-semibold tracking-[0.28em] text-vp-muted">
                VP
              </span>
            </div>
            <nav className="flex flex-col items-center gap-2" aria-label="Console sections">
              <a
                href="#capabilities"
                title="Capabilities"
                aria-label="Capabilities"
                onClick={() => setRail("capabilities")}
                className={railClass("capabilities")}
              >
                <IconShield />
              </a>
              <a
                href="#stream"
                title="Operator Stream"
                aria-label="Operator Stream"
                onClick={() => setRail("stream")}
                className={railClass("stream")}
              >
                <IconTerminal />
              </a>
              <a
                href="#sources"
                title="Validated Sources"
                aria-label="Validated Sources"
                onClick={() => setRail("sources")}
                className={railClass("sources")}
              >
                <IconDatabase />
              </a>
              <a
                href="#scheduler"
                title="Scheduled Jobs"
                aria-label="Scheduled Jobs"
                onClick={() => setRail("scheduler")}
                className={railClass("scheduler")}
              >
                <IconCalendar />
              </a>
              <a
                href="#snapshots"
                title="Snapshots"
                aria-label="Snapshots"
                onClick={() => setRail("snapshots")}
                className={railClass("snapshots")}
              >
                <IconFolder />
              </a>
              <a
                href="#subagents"
                title="Subagents"
                aria-label="Subagents"
                onClick={() => setRail("subagents")}
                className={railClass("subagents")}
              >
                <IconNodes />
              </a>
              <a
                href="#audit"
                title="Policy Audit Trail"
                aria-label="Policy Audit Trail"
                onClick={() => setRail("audit")}
                className={railClass("audit")}
              >
                <IconLock />
              </a>
            </nav>
          </div>
          <div className="flex flex-col items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                online
                  ? "bg-vp-verified shadow-[0_0_12px_#00E5A0]"
                  : status === "offline"
                    ? "bg-vp-block shadow-[0_0_12px_#FF3366]"
                    : "bg-vp-warn vp-pulse"
              }`}
            />
            <span className="font-mono text-[8px] uppercase tracking-[0.18em] text-vp-muted/70">
              v0.1.0
            </span>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {integrityLockdown.active ? (
            <div
              role="alert"
              className="border-b-4 border-vp-block bg-vp-block px-4 py-3 text-vp-void shadow-[0_0_32px_rgba(255,51,102,0.45)]"
            >
              <div className="mx-auto flex max-w-[1640px] flex-col gap-1 sm:px-2">
                <p className="font-mono text-sm font-black uppercase tracking-[0.22em]">
                  INTEGRITY LOCKDOWN
                </p>
                <p className="text-sm font-semibold">
                  {integrityLockdown.reason || "Audit or validated-source integrity verification failed."}
                </p>
                <p className="font-mono text-[11px] uppercase tracking-[0.12em]">
                  {integrityLockdown.detectedAt
                    ? `Detected ${integrityLockdown.detectedAt}`
                    : "Detection time unavailable"}
                  {typeof integrityLockdown.auditBrokenAtId === "number"
                    ? ` · Broken audit id ${integrityLockdown.auditBrokenAtId}`
                    : ""}
                  {integrityLockdown.badSourceIds && integrityLockdown.badSourceIds.length > 0
                    ? ` · Bad source ids ${integrityLockdown.badSourceIds.join(", ")}`
                    : ""}
                </p>
              </div>
            </div>
          ) : null}
          <header className="sticky top-0 z-30 border-b border-vp-border/70 bg-vp-void/80 backdrop-blur-2xl">
            <div className="mx-auto flex max-w-[1640px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
              <div className="flex min-w-0 items-center gap-3">
                <div className="vp-orb-sm h-8 w-8 shrink-0 rounded-full lg:hidden" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.26em] text-vp-muted">
                      Vanta Prime
                    </span>
                    <span className="hidden rounded border border-vp-border bg-vp-void/50 px-1.5 py-0.5 font-mono text-[8px] text-vp-muted sm:inline">
                      v0.1.0
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <h1 className="truncate text-sm font-semibold tracking-tight sm:text-base">
                      Operator Console
                    </h1>
                    <span className="hidden rounded-full border border-vp-electric/20 bg-vp-electric/[0.06] px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-electric/90 md:inline-flex">
                      SMF Works · MIT
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] ${
                    online
                      ? "border-vp-verified/35 bg-vp-verified/[0.07] text-vp-verified"
                      : status === "offline"
                        ? "border-vp-block/35 bg-vp-block/[0.08] text-vp-block"
                        : "border-vp-warn/35 bg-vp-warn/[0.07] text-vp-warn"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      online
                        ? "bg-vp-verified shadow-[0_0_10px_#00E5A0]"
                        : status === "offline"
                          ? "bg-vp-block shadow-[0_0_10px_#FF3366]"
                          : "bg-vp-warn vp-pulse"
                    }`}
                  />
                  {statusLabel}
                </span>

                <button
                  type="button"
                  role="switch"
                  aria-checked={regulatoryOn}
                  onClick={() => void toggleRegulatory()}
                  className={`group inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-medium transition ${
                    regulatoryOn
                      ? "border-vp-verified/40 bg-vp-verified/[0.08] text-vp-verified"
                      : "border-vp-border bg-vp-void/50 text-vp-muted hover:border-vp-electric/30 hover:text-vp-text"
                  }`}
                >
                  <span
                    className={`relative inline-flex h-4 w-8 items-center rounded-full border transition-colors ${
                      regulatoryOn
                        ? "border-vp-verified/70 bg-vp-verified/20"
                        : "border-vp-border bg-vp-void"
                    }`}
                  >
                    <span
                      className={`inline-block h-2.5 w-2.5 rounded-full transition-all ${
                        regulatoryOn
                          ? "translate-x-[18px] bg-vp-verified shadow-[0_0_8px_#00E5A0]"
                          : "translate-x-[3px] bg-vp-muted/70"
                      }`}
                    />
                  </span>
                  <span className="font-mono uppercase tracking-[0.12em]">
                    Regulatory {regulatoryOn ? "on" : "off"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setWizardOpen(true)}
                  className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[10px] font-medium"
                >
                  Setup Wizard
                </button>

                <button
                  type="button"
                  aria-label="Sign out"
                  onClick={() => {
                    window.localStorage.removeItem("vp_gateway_token");
                    setToken("");
                    setTokenInput("");
                  }}
                  className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[10px] font-medium"
                >
                  <IconPower className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            </div>
          </header>

          <main className="mx-auto w-full max-w-[1640px] flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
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
              <section
                id="capabilities"
                className="vp-panel vp-panel-top-line overflow-hidden rounded-2xl p-5 xl:col-span-12"
              >
                  <SectionTitle
                    icon={<IconShield />}
                    kicker="Security posture"
                    title="Capabilities"
                    meta={`${enabledCount} of ${meta.length} online`}
                  />
                  <p className="mt-3 text-[11px] leading-5 text-vp-muted">
                    Every privileged capability starts off. Enable only what the
                    mission needs; approvals stay with the operator.
                  </p>
                  {meta.length === 0 ? (
                    <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                      {[0, 1, 2, 3].map((i) => (
                        <div
                          key={i}
                          className="vp-shimmer h-36 rounded-xl border border-vp-border/60"
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                      {meta.map((cap) => {
                        const state = settings?.capabilities[cap.key] ?? {
                          enabled: false,
                          approval: cap.defaultApproval,
                        };
                        return (
                          <CapabilityCard
                            key={cap.key}
                            cap={cap}
                            state={state}
                            onToggle={(enabled) =>
                              void setCapability(cap.key, { enabled })
                            }
                            onApproval={(approval) =>
                              void setCapability(cap.key, { approval })
                            }
                          />
                        );
                      })}
                    </div>
                  )}
                </section>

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
                <section
                  id="stream"
                  className="vp-panel vp-panel-top-line flex flex-1 flex-col overflow-hidden rounded-2xl"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
                    <SectionTitle
                      icon={<IconTerminal />}
                      kicker="Live session"
                      title="Operator Stream"
                    />
                    <div className="flex items-center gap-2 rounded-full border border-vp-border/80 bg-vp-void/50 px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.16em] text-vp-muted">
                      <span className="vp-pulse h-1.5 w-1.5 rounded-full bg-vp-electric shadow-[0_0_8px_#00D2FF]" />
                      {streaming ? "streaming" : "live"}
                    </div>
                  </div>
                  <div className="vp-scroll flex min-h-[320px] flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-4 sm:px-5">
                    {transcript.map((entry, index) => (
                      <StreamRow
                        key={`${entry.timestamp}-${entry.role}-${index}`}
                        item={{
                          id: index,
                          kind: entry.role === "assistant" ? "reply" : "info",
                          text:
                            entry.role === "user"
                              ? `You: ${entry.content}`
                              : entry.content,
                        }}
                      />
                    ))}
                    {streaming && (
                      <div
                        aria-live="polite"
                        aria-label="Streaming assistant response"
                        className="flex gap-3 rounded-xl border border-vp-electric/30 bg-vp-electric/[0.06] px-3.5 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] text-vp-electric">
                            <span className="vp-pulse h-1.5 w-1.5 rounded-full bg-vp-electric" />
                            Streaming
                          </div>
                          <div className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-vp-text">
                            {streamingText || "Waiting for model tokens…"}
                          </div>
                        </div>
                      </div>
                    )}
                    {stream.map((item) => (
                      <StreamRow key={item.id} item={item} />
                    ))}
                    {stream.length === 1 && transcript.length === 0 && !streaming && (
                      <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-vp-border/70 bg-vp-void/20 px-6 py-10 text-center">
                        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-vp-electric/25 bg-vp-electric/[0.06] text-vp-electric shadow-[0_0_30px_rgba(0,210,255,0.12)]">
                          <IconTerminal className="h-5 w-5" />
                        </div>
                        <div>
                          <div className="text-sm font-semibold text-vp-text">
                            Ready for your first task
                          </div>
                          <div className="mt-1.5 max-w-sm text-xs leading-5 text-vp-muted">
                            Enable a capability in Security Posture, or try one of these prompts. Every call stays policy-gated and audited.
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          {[
                            "Summarize the workspace",
                            "Draft a nightly digest",
                            "List enabled capabilities",
                          ].map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              onClick={() => setPrompt(suggestion)}
                              className="vp-button-ghost cursor-pointer rounded-full px-3 py-1.5 text-[11px]"
                            >
                              {suggestion}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <form
                    onSubmit={(e) => void sendPrompt(e)}
                    className="border-t border-vp-border/70 bg-vp-void/30 p-4"
                  >
                    <div className="flex flex-col gap-2.5 sm:flex-row">
                      <div className="relative min-w-0 flex-1">
                        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-vp-muted/60">
                          <IconTerminal className="h-4 w-4" />
                        </span>
                        <input
                          value={prompt}
                          onChange={(e) => setPrompt(e.target.value)}
                          placeholder="Give Vanta Prime a task…"
                          className="vp-control w-full rounded-xl py-3 pl-10 pr-3 text-sm"
                          disabled={!online}
                        />
                      </div>
                      {turnRunning ? (
                        <button
                          type="button"
                          onClick={() => void stopTurn()}
                          className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl border border-vp-block/50 bg-vp-block/15 px-5 py-3 text-sm font-semibold text-vp-block transition hover:bg-vp-block/25"
                        >
                          Stop <IconX className="h-4 w-4" />
                        </button>
                      ) : (
                        <button
                          type="submit"
                          disabled={!online || !prompt.trim()}
                          className="vp-button-primary inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:cursor-not-allowed"
                        >
                          Execute <IconArrowRight className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3 px-1 font-mono text-[9px] uppercase tracking-[0.14em] text-vp-muted/70">
                      <span>Policy-gated · audit-logged</span>
                      <span className={regulatoryOn ? "text-vp-verified" : ""}>
                        {regulatoryOn ? "Strict citations" : "Standard mode"}
                      </span>
                    </div>
                  </form>
                </section>

                {approvals.length > 0 && (
                  <section className="vp-panel vp-panel-warn overflow-hidden rounded-2xl">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-warn/20 bg-vp-warn/[0.04] px-5 py-4">
                      <SectionTitle
                        icon={<IconAlert />}
                        kicker="Human in the loop"
                        title="Pending approvals"
                        meta={`${approvals.length} waiting`}
                        tone="warn"
                      />
                      <span className="vp-pulse rounded-full border border-vp-warn/40 bg-vp-warn/10 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-warn">
                        action needed
                      </span>
                    </div>
                    <div className="space-y-3 p-4">
                      {approvals.map((apr) => (
                        <div
                          key={apr.id}
                          className="rounded-xl border border-vp-warn/25 bg-vp-void/50 p-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-xs font-semibold text-vp-text">
                                  {apr.toolName}
                                </span>
                                <span className="rounded-full border border-vp-warn/40 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-warn">
                                  {apr.riskLevel} risk
                                </span>
                              </div>
                              <div className="mt-1 text-xs leading-5 text-vp-muted">
                                {apr.summary}
                              </div>
                            </div>
                            <span className="font-mono text-[9px] text-vp-muted/60">
                              {apr.id}
                            </span>
                          </div>
                          <pre className="vp-scroll mt-3 max-h-36 overflow-auto rounded-lg border border-vp-border/80 bg-vp-void/70 p-3 font-mono text-[10px] leading-5 text-vp-muted">
                            {JSON.stringify(apr.args, null, 2)}
                          </pre>
                          {apr.diffPreview && (
                            <pre className="vp-scroll mt-2 max-h-40 overflow-auto rounded-lg border border-vp-border/80 bg-vp-void/70 p-3 font-mono text-[10px] leading-5 text-vp-muted">
                              {apr.diffPreview}
                            </pre>
                          )}
                          <div className="mt-3 flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => void respondApproval(apr.id, false)}
                              className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium"
                            >
                              <IconX className="h-3.5 w-3.5" /> Deny
                            </button>
                            <button
                              type="button"
                              onClick={() => void respondApproval(apr.id, true)}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-vp-verified/50 bg-vp-verified/15 px-3 py-2 text-xs font-semibold text-vp-verified transition hover:bg-vp-verified/25"
                            >
                              <IconCheck className="h-3.5 w-3.5" /> Approve
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>

              <section
                id="sources"
                className="vp-panel overflow-hidden rounded-2xl xl:col-span-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
                  <SectionTitle
                    icon={<IconDatabase />}
                    kicker="Regulatory evidence"
                    title="Validated Sources"
                    meta={`${sources.length} registered`}
                  />
                  <span className="rounded-full border border-vp-border/80 bg-vp-void/50 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                    SHA-256 · FTS5
                  </span>
                </div>
                <div className="p-5">
                  {sources.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
                      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-vp-border/80 bg-vp-surface/60 text-vp-muted">
                        <IconDatabase />
                      </div>
                      <div className="mt-3 text-xs font-medium text-vp-text">
                        No sources registered
                      </div>
                      <div className="mt-1 text-[11px] text-vp-muted">
                        Regulatory Mode holds the agent until evidence is
                        validated.
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {sources.map((s) => (
                        <div
                          key={s.id}
                          className="flex items-start gap-3 rounded-xl border border-vp-border/80 bg-vp-void/35 p-3 transition hover:border-vp-electric/30"
                        >
                          <span className="mt-0.5 rounded-md border border-vp-electric/30 bg-vp-electric/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-vp-electric">
                            {s.id}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium text-vp-text">
                              {s.title}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] text-vp-muted/80">
                              <span>v{s.version}</span>
                              <span className="text-vp-border">/</span>
                              <span>{s.sha256.slice(0, 12)}…</span>
                              {s.uri && (
                                <>
                                  <span className="text-vp-border">/</span>
                                  <span className="truncate">{s.uri}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void removeSource(s.id)}
                            title={`Remove ${s.id}`}
                            aria-label={`Remove ${s.id}`}
                            className="vp-button-ghost flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-vp-muted hover:text-vp-block"
                          >
                            <IconTrash className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <form
                    onSubmit={(e) => void ingestSource(e)}
                    className="mt-5 space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/35 p-4"
                  >
                    <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted">
                      <IconPlus className="h-3.5 w-3.5 text-vp-electric" />
                      Register source
                    </div>
                    <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-6">
                      <label className="block sm:col-span-2">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Title
                        </span>
                        <input
                          value={srcTitle}
                          onChange={(e) => setSrcTitle(e.target.value)}
                          placeholder="Regulation title"
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block sm:col-span-2">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          URI
                        </span>
                        <input
                          value={srcUri}
                          onChange={(e) => setSrcUri(e.target.value)}
                          placeholder="Optional"
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block sm:col-span-2">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Version
                        </span>
                        <input
                          value={srcVersion}
                          onChange={(e) => setSrcVersion(e.target.value)}
                          placeholder="1"
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block sm:col-span-6">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Source text
                        </span>
                        <textarea
                          value={srcText}
                          onChange={(e) => setSrcText(e.target.value)}
                          placeholder="Paste source text…"
                          rows={3}
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-[9px] uppercase tracking-wider text-vp-muted/70">
                        Writes are policy-gated.
                      </span>
                      <button
                        type="submit"
                        disabled={!srcTitle.trim() || !srcText.trim()}
                        className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
                      >
                        Ingest
                      </button>
                    </div>
                  </form>
                </div>
              </section>

              <section
                id="scheduler"
                className="vp-panel overflow-hidden rounded-2xl xl:col-span-12"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
                  <SectionTitle
                    icon={<IconCalendar />}
                    kicker="Autonomous heartbeat"
                    title="Scheduled Jobs"
                    meta={`${jobs.length} configured`}
                  />
                  <span className="hidden rounded-full border border-vp-border/80 bg-vp-void/50 px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-vp-muted sm:inline">
                    croner · sqlite
                  </span>
                </div>
                <div className="p-5">
                  {jobs.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
                      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-vp-border/80 bg-vp-surface/60 text-vp-muted">
                        <IconCalendar />
                      </div>
                      <div className="mt-3 text-xs font-medium text-vp-text">
                        No scheduled jobs
                      </div>
                      <div className="mt-1 text-[11px] text-vp-muted">
                        Cron output is delivered back into the Operator Stream.
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {jobs.map((job) => (
                        <div
                          key={job.id}
                          className="rounded-xl border border-vp-border/80 bg-vp-void/35 p-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    job.enabled
                                      ? "bg-vp-verified shadow-[0_0_8px_#00E5A0]"
                                      : "bg-vp-muted/50"
                                  }`}
                                />
                                <span className="truncate text-xs font-medium text-vp-text">
                                  {job.name}
                                </span>
                              </div>
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[9px] text-vp-muted/80">
                                <span className="rounded border border-vp-border/80 bg-vp-surface/50 px-1.5 py-0.5">
                                  {job.cronExpr}
                                </span>
                                <span className="rounded border border-vp-border/80 bg-vp-surface/50 px-1.5 py-0.5">
                                  {job.targetChannel}
                                </span>
                                <span className="text-vp-border">·</span>
                                <span>{job.timezone}</span>
                                {job.regulatoryMode && (
                                  <span className="rounded border border-vp-verified/30 bg-vp-verified/[0.06] px-1.5 py-0.5 text-vp-verified">
                                    regulatory
                                  </span>
                                )}
                              </div>
                              <div className="mt-2 line-clamp-2 text-[11px] leading-5 text-vp-muted">
                                {job.prompt}
                              </div>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void setCronEnabled(job.id, !job.enabled)
                                }
                                className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium"
                              >
                                {job.enabled ? "Pause" : "Enable"}
                              </button>
                              <button
                                type="button"
                                onClick={() => void triggerCron(job.id)}
                                className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium"
                              >
                                Run
                              </button>
                              <button
                                type="button"
                                onClick={() => void deleteCron(job.id)}
                                aria-label={`Delete ${job.name}`}
                                className="vp-button-ghost flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-vp-muted hover:text-vp-block"
                              >
                                <IconTrash className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <form
                    onSubmit={(e) => void createCron(e)}
                    className="mt-5 space-y-3 rounded-xl border border-vp-border/70 bg-vp-void/35 p-4"
                  >
                    <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-vp-muted">
                      <IconPlus className="h-3.5 w-3.5 text-vp-electric" />
                      New scheduled job
                    </div>
                    <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <label className="block">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Job name
                        </span>
                        <input
                          value={cronName}
                          onChange={(e) => setCronName(e.target.value)}
                          placeholder="Nightly digest"
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Cron expression
                        </span>
                        <input
                          value={cronExpr}
                          onChange={(e) => setCronExpr(e.target.value)}
                          placeholder="0 2 * * *"
                          className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Target channel
                        </span>
                        <input
                          value={cronChannel}
                          onChange={(e) => setCronChannel(e.target.value)}
                          placeholder="web"
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block cursor-pointer">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Regulatory Mode
                        </span>
                        <span className="flex items-center gap-2 rounded-lg border border-vp-border/70 bg-vp-void/50 px-3 py-2 text-[11px] text-vp-muted">
                          <input
                            type="checkbox"
                            checked={cronRegulatory}
                            onChange={(e) => setCronRegulatory(e.target.checked)}
                            className="accent-[#00D2FF]"
                          />
                          Require validated sources
                        </span>
                      </label>
                      <label className="block sm:col-span-2 lg:col-span-4">
                        <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                          Prompt
                        </span>
                        <input
                          value={cronPrompt}
                          onChange={(e) => setCronPrompt(e.target.value)}
                          placeholder="Prompt to run"
                          className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                        />
                      </label>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-[9px] uppercase tracking-wider text-vp-muted/70">
                        Cron writes are capability-gated.
                      </span>
                      <button
                        type="submit"
                        disabled={!cronName.trim() || !cronPrompt.trim()}
                        className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
                      >
                        Schedule
                      </button>
                    </div>
                  </form>
                </div>
              </section>
            </div>

            <section id="subagents" className="vp-panel overflow-hidden rounded-2xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
                <SectionTitle
                  icon={<IconNodes />}
                  kicker="Isolated children"
                  title="Subagents"
                  meta={`${subagents.length} recorded`}
                />
                <button
                  type="button"
                  onClick={() => void refreshSubagents()}
                  className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
                >
                  Refresh
                </button>
              </div>
              <div className="vp-scroll max-h-[320px] overflow-y-auto p-5">
                {subagents.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
                    <div className="text-xs font-medium text-vp-text">No subagents yet</div>
                    <div className="mt-1 text-[11px] text-vp-muted">
                      Defender children run read-only analysis. Kill stops a running child immediately.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {subagents.map((child) => (
                      <div
                        key={child.id}
                        className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-vp-border/80 bg-vp-void/35 p-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-xs font-medium text-vp-text">
                              {child.id}
                            </span>
                            <span className="rounded-full border border-vp-electric/25 bg-vp-electric/[0.06] px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-electric">
                              {child.role}
                            </span>
                            <span className="rounded-full border border-vp-border/80 bg-vp-void/50 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                              {child.backend}
                            </span>
                            <span className="rounded-full border border-vp-border/80 px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-vp-muted">
                              {child.status}
                            </span>
                          </div>
                          <div className="mt-1 truncate text-[11px] text-vp-muted">{child.task}</div>
                          <div className="mt-1 font-mono text-[9px] text-vp-muted/80">
                            {child.capabilities.length}{" "}
                            {child.capabilities.length === 1 ? "capability" : "capabilities"}
                            {child.killedAt ? ` · killed ${child.killedAt.replace("T", " ").slice(0, 19)}` : ""}
                            {child.terminationVerified === true ? " · termination verified" : ""}
                          </div>
                        </div>
                        {child.status === "running" && (
                          <button
                            type="button"
                            onClick={() => void killSubagent(child.id)}
                            className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium text-vp-block"
                          >
                            Kill
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section id="snapshots" className="vp-panel overflow-hidden rounded-2xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
                <SectionTitle
                  icon={<IconFolder />}
                  kicker="Provenance rollback"
                  title="Snapshots"
                  meta={`${snapshots.length} recorded`}
                />
                <button
                  type="button"
                  onClick={() => void refreshSnapshots()}
                  className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
                >
                  <IconRefresh className="h-3.5 w-3.5" /> Refresh
                </button>
              </div>
              <div className="vp-scroll max-h-[320px] overflow-y-auto p-5">
                {snapshots.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-vp-border/80 bg-vp-void/30 px-4 py-6 text-center">
                    <div className="text-xs font-medium text-vp-text">No snapshots recorded</div>
                    <div className="mt-1 text-[11px] text-vp-muted">
                      Workspace writes record content-addressed before/after snapshots for operator restore.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {snapshots.map((snapshot) => (
                      <div
                        key={snapshot.id}
                        className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-vp-border/80 bg-vp-void/35 p-3"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-vp-text">
                            {snapshot.path}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] text-vp-muted/80">
                            <span>{snapshot.toolName}</span>
                            <span className="text-vp-border">/</span>
                            <span>{snapshot.createdAt.replace("T", " ").slice(0, 19)}</span>
                            {snapshot.proposalId && (
                              <>
                                <span className="text-vp-border">/</span>
                                <span>proposal {snapshot.proposalId.slice(0, 8)}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void restoreSnapshot(snapshot.id)}
                          className="vp-button-ghost cursor-pointer rounded-lg px-2.5 py-1.5 text-[10px] font-medium"
                        >
                          Restore
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section id="audit" className="vp-panel overflow-hidden rounded-2xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-vp-border/70 px-5 py-4">
                <SectionTitle
                  icon={<IconLock />}
                  kicker="Tamper-evident history"
                  title="Policy Audit Trail"
                  meta={`${audit.length} recent events`}
                />
                <div className="flex flex-wrap items-center gap-2">
                  {auditCheck && (
                    <span
                      className={`rounded-full border px-2.5 py-1 font-mono text-[9px] uppercase tracking-wider ${
                        auditCheck.includes("OK")
                          ? "border-vp-verified/40 bg-vp-verified/[0.07] text-vp-verified"
                          : "border-vp-block/40 bg-vp-block/[0.07] text-vp-block"
                      }`}
                    >
                      {auditCheck}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void verifyAudit()}
                    className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
                  >
                    <IconShield className="h-3.5 w-3.5" /> Verify chain
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshAudit()}
                    className="vp-button-ghost inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-[10px] font-medium"
                  >
                    <IconRefresh className="h-3.5 w-3.5" /> Refresh
                  </button>
                </div>
              </div>
              <div className="vp-scroll max-h-[320px] overflow-y-auto">
                {audit.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 px-5 py-10 text-center">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-vp-border/70 bg-vp-void/40 text-vp-muted/70">
                      <IconLock className="h-4 w-4" />
                    </div>
                    <div className="text-xs font-semibold text-vp-text">
                      No audit events recorded yet
                    </div>
                    <div className="max-w-sm text-[11px] leading-5 text-vp-muted">
                      Every policy decision, tool call, and approval will appear here as it happens.
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-vp-border/50">
                    {audit.map((ev) => (
                      <div
                        key={ev.id}
                        className={`flex flex-wrap items-start gap-x-3 gap-y-1 border-l-2 px-5 py-2.5 font-mono text-[10px] leading-5 ${
                          ev.outcome === "allow"
                            ? "border-l-vp-verified/50"
                            : ev.outcome === "block"
                              ? "border-l-vp-block/60"
                              : "border-l-vp-warn/60"
                        }`}
                      >
                        <span className="text-vp-muted/50">#{ev.id}</span>
                        <span className="text-vp-muted/70">
                          {ev.timestamp.replace("T", " ").slice(0, 19)}
                        </span>
                        <span className="font-semibold text-vp-text">
                          {ev.toolName}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${
                            ev.outcome === "allow"
                              ? "border-vp-verified/30 text-vp-verified"
                              : ev.outcome === "block"
                                ? "border-vp-block/30 text-vp-block"
                                : "border-vp-warn/30 text-vp-warn"
                          }`}
                        >
                          {ev.outcome}
                        </span>
                        <span className="text-vp-muted/60">{ev.hookId}</span>
                        {ev.code && (
                          <span
                            className={
                              ev.outcome === "allow"
                                ? "text-vp-verified"
                                : ev.outcome === "block"
                                  ? "text-vp-block"
                                  : "text-vp-warn"
                            }
                          >
                            {ev.code}
                          </span>
                        )}
                        {ev.reason && (
                          <span className="w-full text-vp-muted/70">
                            {ev.reason}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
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

function Backdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,rgba(0,210,255,0.11),transparent_42%),radial-gradient(ellipse_at_bottom_right,rgba(0,112,243,0.14),transparent_48%),linear-gradient(180deg,#050507_0%,#070a12_55%,#050507_100%)]" />
      <div className="vp-grid absolute inset-0" />
      <div className="absolute -left-48 -top-48 h-[34rem] w-[34rem] rounded-full bg-vp-electric/10 blur-3xl" />
      <div className="absolute -bottom-56 -right-48 h-[38rem] w-[38rem] rounded-full bg-vp-deep/15 blur-3xl" />
      <div className="vp-noise absolute inset-0 opacity-[0.06]" />
    </div>
  );
}

function HeroOrb() {
  return (
    <div className="relative hidden h-[220px] w-[260px] shrink-0 items-center justify-center md:flex">
      <div className="vp-hero-halo absolute h-64 w-64 rounded-full" />
      <div className="vp-orbit vp-drift absolute h-56 w-56 rounded-full" />
      <div className="vp-orbit-strong absolute h-40 w-40 rounded-full" />
      <div className="vp-orb vp-float relative z-10 h-24 w-24 rounded-full" />
      <div className="vp-pedestal absolute bottom-3 h-8 w-44 rounded-full" />
      <div className="vp-glow-line absolute bottom-7 h-px w-32" />
      <span className="absolute right-5 top-2 font-mono text-[9px] uppercase tracking-[0.2em] text-vp-electric/80">
        Vanta Core
      </span>
      <span className="absolute bottom-2 left-2 font-mono text-[9px] uppercase tracking-[0.2em] text-vp-muted/70">
        Local Execution
      </span>
    </div>
  );
}

function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "electric" | "verified" | "muted";
}) {
  const tones: Record<string, string> = {
    electric: "border-vp-electric/25 bg-vp-electric/[0.05] text-vp-electric",
    verified: "border-vp-verified/25 bg-vp-verified/[0.05] text-vp-verified",
    muted: "border-vp-border/80 bg-vp-void/40 text-vp-text",
  };
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${tones[tone]}`}>
      <div className="font-mono text-lg font-semibold tracking-tight">
        {value}
      </div>
      <div className="mt-0.5 text-[9px] uppercase tracking-[0.16em] text-vp-muted">
        {label}
      </div>
    </div>
  );
}

function SectionTitle({
  icon,
  kicker,
  title,
  meta,
  tone = "electric",
}: {
  icon: ReactNode;
  kicker: string;
  title: string;
  meta?: string;
  tone?: "electric" | "warn";
}) {
  const accent =
    tone === "warn"
      ? "border-vp-warn/25 bg-vp-warn/[0.06] text-vp-warn"
      : "border-vp-electric/20 bg-vp-electric/[0.05] text-vp-electric";
  return (
    <div className="flex items-start gap-3">
      <span
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${accent}`}
      >
        {icon}
      </span>
      <div>
        <div
          className={`text-[9px] font-semibold uppercase tracking-[0.22em] ${
            tone === "warn" ? "text-vp-warn" : "text-vp-electric"
          }`}
        >
          {kicker}
        </div>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
          <h2 className="text-base font-semibold tracking-tight text-vp-text">
            {title}
          </h2>
          {meta && (
            <span className="font-mono text-[10px] text-vp-muted">{meta}</span>
          )}
        </div>
      </div>
    </div>
  );
}

const RISK_DOT: Record<string, string> = {
  low: "bg-vp-verified",
  medium: "bg-vp-warn",
  high: "bg-vp-block",
};

function CapabilityCard({
  cap,
  state,
  onToggle,
  onApproval,
}: {
  cap: CapMeta;
  state: CapState;
  onToggle: (enabled: boolean) => void;
  onApproval: (approval: "ask" | "allow") => void;
}) {
  return (
    <div
      className={`group relative overflow-hidden rounded-xl border p-3.5 transition-all duration-200 ${
        state.enabled
          ? "border-vp-electric/45 bg-[linear-gradient(135deg,rgba(0,210,255,0.09),rgba(0,112,243,0.04))] shadow-[0_0_24px_rgba(0,210,255,0.06)]"
          : "border-vp-border/80 bg-vp-void/45 hover:border-vp-electric/25"
      }`}
    >
      {state.enabled && (
        <span className="pointer-events-none absolute right-0 top-0 h-14 w-14 bg-vp-electric/10 blur-2xl" />
      )}
      <div className="relative flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
              state.enabled
                ? "border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                : "border-vp-border bg-vp-surface/60 text-vp-muted"
            }`}
          >
            {capabilityIcon(cap.key)}
          </span>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold leading-tight text-vp-text">
              {cap.label}
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-vp-muted/80">
              {cap.key}
            </div>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={state.enabled}
          aria-label={`${state.enabled ? "Disable" : "Enable"} ${cap.label}`}
          onClick={() => onToggle(!state.enabled)}
          className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            state.enabled
              ? "border-vp-electric/70 bg-vp-electric/25"
              : "border-vp-muted/50 bg-vp-void"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full transition-all ${
              state.enabled
                ? "translate-x-[18px] bg-vp-electric shadow-[0_0_10px_rgba(0,210,255,0.8)]"
                : "translate-x-[2px] bg-vp-muted/90"
            }`}
          />
        </button>
      </div>

      <p className="relative mt-3 text-xs leading-5 text-vp-muted">
        {cap.description}
      </p>

      <div className="relative mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-vp-border/60 pt-2.5">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${RISK_STYLES[cap.risk]}`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${RISK_DOT[cap.risk] ?? "bg-vp-muted"}`}
          />
          {cap.risk}
        </span>
        {state.enabled ? (
          <label className="flex items-center gap-1.5 text-[10px] text-vp-muted">
            <span className="font-mono text-[10px] uppercase tracking-wider">
              approval
            </span>
            <select
              value={state.approval}
              onChange={(e) =>
                onApproval(e.target.value as "ask" | "allow")
              }
              className="vp-control rounded-md px-2 py-1 text-[10px]"
            >
              <option value="ask">ask</option>
              <option value="allow">allow</option>
            </select>
          </label>
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-wider text-vp-muted/75">
            standby
          </span>
        )}
      </div>
    </div>
  );
}

const STREAM_META: Record<
  StreamItem["kind"],
  {
    label: string;
    tone: string;
    border: string;
    card: string;
    iconBg: string;
    text: string;
  }
> = {
  info: {
    label: "SYSTEM",
    tone: "text-vp-muted",
    border: "border-vp-border/80",
    card: "bg-vp-void/45",
    iconBg: "bg-vp-surface/50",
    text: "text-vp-muted",
  },
  reply: {
    label: "VANTA",
    tone: "text-vp-electric",
    border: "border-vp-electric/25",
    card: "bg-vp-electric/[0.045]",
    iconBg: "bg-vp-electric/10",
    text: "text-vp-text",
  },
  block: {
    label: "POLICY",
    tone: "text-vp-block",
    border: "border-vp-block/35",
    card: "bg-vp-block/[0.06]",
    iconBg: "bg-vp-block/10",
    text: "text-vp-text/90",
  },
  delivery: {
    label: "DELIVERY",
    tone: "text-vp-verified",
    border: "border-vp-verified/30",
    card: "bg-vp-verified/[0.05]",
    iconBg: "bg-vp-verified/10",
    text: "text-vp-text/90",
  },
  error: {
    label: "ERROR",
    tone: "text-vp-block",
    border: "border-vp-block/45",
    card: "bg-vp-block/[0.08]",
    iconBg: "bg-vp-block/15",
    text: "text-vp-text/90",
  },
  verdict: {
    label: "VERIFY",
    tone: "text-vp-electric",
    border: "border-vp-electric/30",
    card: "bg-vp-electric/[0.05]",
    iconBg: "bg-vp-electric/10",
    text: "text-vp-text/90",
  },
};

function StreamRow({ item }: { item: StreamItem }) {
  const meta = STREAM_META[item.kind];
  return (
    <div
      className={`flex gap-3 rounded-xl border px-3.5 py-3 ${meta.border} ${meta.card}`}
    >
      <span
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${meta.border} ${meta.iconBg} ${meta.tone}`}
      >
        <StreamIcon kind={item.kind} />
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={`flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] ${meta.tone}`}
        >
          {meta.label}
          {item.chip && (
            <span
              className={`rounded border px-1.5 py-0.5 text-[9px] tracking-wider ${
                item.chip === "PASS" || item.chip === "REPAIRED"
                  ? "border-vp-verified/40 text-vp-verified"
                  : "border-vp-block/40 text-vp-block"
              }`}
            >
              {item.chip}
            </span>
          )}
          <span className="h-px w-5 bg-current opacity-30" />
        </div>
        <div
          className={`mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-5 ${meta.text}`}
        >
          {item.text}
        </div>
      </div>
    </div>
  );
}

function StreamIcon({ kind }: { kind: StreamItem["kind"] }) {
  if (kind === "reply") return <IconSparkles className="h-3.5 w-3.5" />;
  if (kind === "block") return <IconLock className="h-3.5 w-3.5" />;
  if (kind === "delivery") return <IconSend className="h-3.5 w-3.5" />;
  if (kind === "error") return <IconAlert className="h-3.5 w-3.5" />;
  if (kind === "verdict") return <IconShield className="h-3.5 w-3.5" />;
  return <IconBolt className="h-3.5 w-3.5" />;
}

function capabilityIcon(key: string): ReactNode {
  if (key.startsWith("filesystem")) return <IconFolder />;
  if (key.startsWith("shell")) return <IconTerminal />;
  if (key.startsWith("backends")) return <IconServer />;
  if (key.startsWith("network")) return <IconGlobe />;
  if (key.startsWith("subagents")) return <IconNodes />;
  if (key.startsWith("skills")) return <IconSparkles />;
  if (key.startsWith("scheduler")) return <IconCalendar />;
  if (key.startsWith("channels")) return <IconSend />;
  if (key.startsWith("acp")) return <IconPlug />;
  if (key.startsWith("memory")) return <IconDatabase />;
  return <IconShield />;
}

type IconProps = { className?: string };

function Glyph({
  className = "h-4 w-4",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

function IconShield({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3 4.5 6v5.4c0 4.5 3.1 7.9 7.5 9.6 4.4-1.7 7.5-5.1 7.5-9.6V6L12 3Z" />
      <path d="m9 12 2 2 4-4" />
    </Glyph>
  );
}

function IconFolder({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Glyph>
  );
}

function IconTerminal({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" />
    </Glyph>
  );
}

function IconServer({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="4" y="4" width="16" height="6" rx="2" />
      <rect x="4" y="14" width="16" height="6" rx="2" />
      <path d="M8 7h.01M8 17h.01" />
    </Glyph>
  );
}

function IconGlobe({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3Z" />
    </Glyph>
  );
}

function IconNodes({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5" cy="19" r="2.2" />
      <circle cx="19" cy="19" r="2.2" />
      <path d="M12 7.2v3.1M6.7 17.1 10.8 13M17.3 17.1 13.2 13" />
    </Glyph>
  );
}

function IconSparkles({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3Z" />
      <path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z" />
    </Glyph>
  );
}

function IconCalendar({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </Glyph>
  );
}

function IconSend({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m22 2-7 20-4-9-9-4 20-7Z" />
      <path d="M22 2 11 13" />
    </Glyph>
  );
}

function IconPlug({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M8 12h8M10 4v4M14 4v4M6 12v2a6 6 0 0 0 12 0v-2" />
    </Glyph>
  );
}

function IconDatabase({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <ellipse cx="12" cy="5" rx="7" ry="3" />
      <path d="M5 5v7c0 1.7 3.1 3 7 3s7-1.3 7-3V5" />
      <path d="M5 12v7c0 1.7 3.1 3 7 3s7-1.3 7-3v-7" />
    </Glyph>
  );
}

function IconLock({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </Glyph>
  );
}

function IconAlert({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3 2.8 19.2A1 1 0 0 0 3.7 21h16.6a1 1 0 0 0 .9-1.8L12 3Z" />
      <path d="M12 9v4M12 17h.01" />
    </Glyph>
  );
}

function IconRefresh({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </Glyph>
  );
}

function IconCheck({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m4 12 5 5L20 6" />
    </Glyph>
  );
}

function IconX({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Glyph>
  );
}

function IconArrowRight({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Glyph>
  );
}

function IconPlus({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 5v14M5 12h14" />
    </Glyph>
  );
}

function IconPower({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3v9" />
      <path d="M7.5 6.8a7 7 0 1 0 9 0" />
    </Glyph>
  );
}

function IconBolt({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="m13 2-8 12h7l-1 8 8-12h-7l1-8Z" />
    </Glyph>
  );
}

function IconTrash({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
    </Glyph>
  );
}

function IconKey({ className = "h-4 w-4" }: IconProps) {
  return (
    <Glyph className={className}>
      <circle cx="8" cy="15" r="4" />
      <path d="m11 12 9-9M17 5l2 2M14 8l2 2" />
    </Glyph>
  );
}
