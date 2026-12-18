import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { GatewayClient } from "./gateway.js";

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

interface StreamItem {
  id: number;
  kind: "info" | "reply" | "block" | "delivery" | "error";
  text: string;
}

interface PromptResult {
  output: string;
  regulatoryPassed?: boolean;
  blockedTools?: Array<{ toolName: string; code: string; reason: string }>;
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
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [stream, setStream] = useState<StreamItem[]>([
    { id: streamSeq++, kind: "info", text: "Vanta Prime Operator Console ready." },
  ]);

  const [prompt, setPrompt] = useState("");
  const [auditCheck, setAuditCheck] = useState<string>("");

  const [srcTitle, setSrcTitle] = useState("");
  const [srcVersion, setSrcVersion] = useState("1");
  const [srcUri, setSrcUri] = useState("");
  const [srcText, setSrcText] = useState("");

  const [cronName, setCronName] = useState("");
  const [cronExpr, setCronExpr] = useState("0 2 * * *");
  const [cronPrompt, setCronPrompt] = useState("");
  const [cronRegulatory, setCronRegulatory] = useState(false);
  const [cronChannel, setCronChannel] = useState("web");

  const clientRef = useRef<GatewayClient | null>(null);

  function pushStream(kind: StreamItem["kind"], text: string): void {
    setStream((prev) => [{ id: streamSeq++, kind, text }, ...prev].slice(0, 200));
  }

  useEffect(() => {
    if (!token) return;
    const configured = import.meta.env.VITE_VANTA_GATEWAY as string | undefined;
    const url =
      configured ??
      `ws://${window.location.hostname || "127.0.0.1"}:4110/?token=${encodeURIComponent(token)}`;
    const client = new GatewayClient(url);
    clientRef.current = client;
    setStatus("connecting");

    client.onEvent((event, params) => {
      if (event === "settingsChanged" && params.settings) {
        setSettings(params.settings as SettingsShape);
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
    });

    client
      .connect()
      .then(async () => {
        setStatus("online");
        const [caps, st, src, aud, cron, pending] = await Promise.all([
          client.request<CapMeta[]>("policy.capabilities"),
          client.request<SettingsShape>("settings.get"),
          client.request<{ sources: SourceShape[] }>("sources.list"),
          client.request<{ events: AuditShape[] }>("audit.tail", { limit: 50 }),
          client.request<{ jobs: CronShape[] }>("cron.list"),
          client.request<{ approvals: ApprovalRecord[] }>("approval.list"),
        ]);
        setMeta(caps);
        setSettings(st);
        setSources(src.sources);
        setAudit(aud.events);
        setJobs(cron.jobs);
        setApprovals(pending.approvals);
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
    pushStream("info", `You: ${text}`);
    try {
      const res = await clientRef.current?.request<PromptResult>("agent.prompt", {
        sessionId: "web",
        prompt: text,
      });
      if (res) {
        pushStream("reply", res.output || "(empty response)");
        for (const blocked of res.blockedTools ?? []) {
          pushStream("block", `Blocked ${blocked.toolName}: ${blocked.code} — ${blocked.reason}`);
        }
      }
      await refreshAudit();
    } catch (err: unknown) {
      pushStream("error", err instanceof Error ? err.message : "Prompt failed");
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
      <div className="min-h-screen bg-vp-void text-vp-text flex items-center justify-center p-6">
        <form
          className="w-full max-w-md bg-vp-surface border border-vp-border rounded-xl p-6 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const value = tokenInput.trim();
            window.localStorage.setItem("vp_gateway_token", value);
            setToken(value);
          }}
        >
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-vp-electric shadow-[0_0_12px_#00D2FF]" />
            <h1 className="text-lg font-semibold tracking-wide">
              VANTA <span className="text-vp-electric">PRIME</span>
            </h1>
          </div>
          <p className="text-sm text-vp-muted">
            Enter the gateway bearer token (from <code>workspace/.gateway-token</code> or{" "}
            <code>VANTA_GATEWAY_TOKEN</code>).
          </p>
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Gateway token"
            className="w-full bg-vp-void border border-vp-border rounded-lg px-3 py-2 text-sm text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
          />
          <button
            type="submit"
            className="w-full px-4 py-2 rounded-lg bg-vp-electric text-vp-void font-semibold text-sm hover:bg-vp-deep hover:text-white transition cursor-pointer"
          >
            Connect
          </button>
        </form>
      </div>
    );
  }

  const enabledCount = settings
    ? Object.values(settings.capabilities).filter((c) => c.enabled).length
    : 0;

  return (
    <div className="min-h-screen bg-vp-void text-vp-text flex flex-col">
      <header className="border-b border-vp-border bg-vp-surface px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-3 w-3 rounded-full bg-vp-electric shadow-[0_0_12px_#00D2FF]" />
          <h1 className="text-lg font-semibold tracking-wide">
            VANTA <span className="text-vp-electric">PRIME</span>
          </h1>
          <span className="text-xs text-vp-muted border border-vp-border px-2 py-0.5 rounded">
            SMF Works · MIT
          </span>
          <span
            className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
              status === "online"
                ? "border-vp-verified/50 text-vp-verified"
                : status === "offline"
                  ? "border-vp-block/60 text-vp-block"
                  : "border-vp-border text-vp-muted"
            }`}
          >
            {status.toUpperCase()}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void toggleRegulatory()}
            className={`px-4 py-1.5 rounded-md text-xs font-semibold border transition cursor-pointer ${
              settings?.regulatory.enabled
                ? "bg-vp-verified/10 border-vp-verified text-vp-verified shadow-[0_0_14px_rgba(0,229,160,0.2)]"
                : "bg-vp-void border-vp-border text-vp-muted hover:border-vp-electric/50"
            }`}
          >
            Regulatory Mode:{" "}
            {settings?.regulatory.enabled ? "ACTIVE (Strict Citations)" : "OFF"}
          </button>
          <button
            type="button"
            onClick={() => {
              window.localStorage.removeItem("vp_gateway_token");
              setToken("");
              setTokenInput("");
            }}
            className="text-xs text-vp-muted hover:text-vp-text border border-vp-border rounded px-2 py-1 cursor-pointer"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="flex-1 grid grid-cols-1 xl:grid-cols-12 gap-5 p-5">
        <section className="xl:col-span-5 bg-vp-surface border border-vp-border rounded-xl p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-vp-electric">
              Security Posture (Default OFF)
            </h2>
            <span className="text-xs text-vp-muted">
              {enabledCount} / {meta.length} enabled
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {meta.map((cap) => {
              const state = settings?.capabilities[cap.key] ?? {
                enabled: false,
                approval: cap.defaultApproval,
              };
              return (
                <div
                  key={cap.key}
                  className={`p-3 rounded-lg border transition ${
                    state.enabled
                      ? "bg-vp-deep/10 border-vp-electric/70"
                      : "bg-vp-void border-vp-border"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold">{cap.label}</span>
                    <button
                      type="button"
                      onClick={() => void setCapability(cap.key, { enabled: !state.enabled })}
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded cursor-pointer ${
                        state.enabled
                          ? "bg-vp-electric text-vp-void font-bold"
                          : "bg-vp-border text-vp-muted"
                      }`}
                    >
                      {state.enabled ? "ON" : "OFF"}
                    </button>
                  </div>
                  <p className="text-[11px] text-vp-muted mt-1">{cap.description}</p>
                  <div className="flex items-center justify-between mt-2 gap-2">
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${RISK_STYLES[cap.risk] ?? ""}`}
                    >
                      {cap.risk}
                    </span>
                    {state.enabled && (
                      <select
                        value={state.approval}
                        onChange={(e) =>
                          void setCapability(cap.key, {
                            approval: e.target.value === "allow" ? "allow" : "ask",
                          })
                        }
                        className="text-[10px] bg-vp-void border border-vp-border rounded px-1 py-0.5 text-vp-text"
                      >
                        <option value="ask">ask</option>
                        <option value="allow">allow</option>
                      </select>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="xl:col-span-7 flex flex-col gap-5">
          <div className="bg-vp-surface border border-vp-border rounded-xl p-5 flex flex-col gap-4">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-vp-electric">
              Operator Stream
            </h2>
            <div className="space-y-2 max-h-[34vh] overflow-y-auto">
              {stream.map((item) => (
                <div
                  key={item.id}
                  className={`p-3 rounded-lg border text-xs font-mono whitespace-pre-wrap ${
                    item.kind === "block"
                      ? "border-vp-block/60 bg-vp-block/10 text-vp-block"
                      : item.kind === "error"
                        ? "border-vp-block/60 bg-vp-block/10 text-vp-block"
                        : item.kind === "delivery"
                          ? "border-vp-verified/50 bg-vp-verified/10 text-vp-verified"
                          : item.kind === "reply"
                            ? "border-vp-electric/60 bg-vp-electric/10 text-vp-text"
                            : "border-vp-border bg-vp-void text-vp-muted"
                  }`}
                >
                  {item.text}
                </div>
              ))}
            </div>
            <form onSubmit={(e) => void sendPrompt(e)} className="flex gap-3 pt-2 border-t border-vp-border">
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={
                  settings?.regulatory.enabled
                    ? "Enter prompt (Regulatory Mode: validated sources only)…"
                    : "Dispatch a prompt to Vanta Prime…"
                }
                className="flex-1 bg-vp-void border border-vp-border rounded-lg px-4 py-2.5 text-sm text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
              />
              <button
                type="submit"
                className="px-5 py-2.5 rounded-lg bg-vp-electric text-vp-void font-semibold text-sm hover:bg-vp-deep hover:text-white transition cursor-pointer"
              >
                Execute
              </button>
            </form>
          </div>

          {approvals.length > 0 && (
            <div className="bg-vp-surface border border-vp-warn/60 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-vp-warn">
                Approval Requests ({approvals.length})
              </h2>
              {approvals.map((apr) => (
                <div
                  key={apr.id}
                  className="bg-vp-void border border-vp-border rounded-lg p-3 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-vp-electric">{apr.toolName}</span>
                    <span className="text-vp-muted">
                      {apr.agentId} / {apr.sessionId} → {apr.backend}
                    </span>
                    <span className={apr.riskLevel === "high" ? "text-vp-block" : "text-vp-warn"}>
                      {apr.riskLevel}
                    </span>
                  </div>
                  <p className="text-vp-text">{apr.summary}</p>
                  <pre className="bg-vp-surface border border-vp-border rounded p-2 overflow-x-auto text-[11px] text-vp-muted">
{JSON.stringify(apr.args, null, 2)}
                  </pre>
                  {apr.diffPreview && (
                    <pre className="bg-vp-void border border-vp-border rounded p-2 overflow-x-auto text-[11px] text-vp-text">
{apr.diffPreview}
                    </pre>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void respondApproval(apr.id, true)}
                      className="text-[10px] text-vp-verified border border-vp-verified/50 rounded px-2 py-1 cursor-pointer"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void respondApproval(apr.id, false)}
                      className="text-[10px] text-vp-block border border-vp-block/50 rounded px-2 py-1 cursor-pointer"
                    >
                      Deny
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="bg-vp-surface border border-vp-border rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-vp-electric">
              Validated Sources
            </h2>
            <div className="space-y-2 max-h-40 overflow-y-auto">
              {sources.length === 0 && (
                <p className="text-xs text-vp-muted">No validated sources registered.</p>
              )}
              {sources.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-2 bg-vp-void border border-vp-border rounded-lg px-3 py-2"
                >
                  <div className="text-xs">
                    <span className="font-mono text-vp-electric">{s.id}</span>{" "}
                    <span className="font-semibold">{s.title}</span>{" "}
                    <span className="text-vp-muted">v{s.version}</span>{" "}
                    <span className="font-mono text-vp-muted">
                      {s.sha256.slice(0, 12)}…
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeSource(s.id)}
                    className="text-[10px] text-vp-block border border-vp-block/50 rounded px-2 py-0.5 cursor-pointer"
                  >
                    remove
                  </button>
                </div>
              ))}
            </div>

            <form onSubmit={(e) => void ingestSource(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={srcTitle}
                  onChange={(e) => setSrcTitle(e.target.value)}
                  placeholder="Title"
                  className="bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
                />
                <input
                  value={srcVersion}
                  onChange={(e) => setSrcVersion(e.target.value)}
                  placeholder="Version"
                  className="bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
                />
              </div>
              <input
                value={srcUri}
                onChange={(e) => setSrcUri(e.target.value)}
                placeholder="URI (optional)"
                className="w-full bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
              />
              <textarea
                value={srcText}
                onChange={(e) => setSrcText(e.target.value)}
                rows={4}
                placeholder="Paste approved document text (Markdown, UTF-8)…"
                className="w-full bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-vp-deep text-white text-xs font-semibold hover:bg-vp-electric hover:text-vp-void transition cursor-pointer"
              >
                Ingest source
              </button>
            </form>
          </div>

          <div className="bg-vp-surface border border-vp-border rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-vp-electric">
              Scheduled Jobs
            </h2>
            <div className="space-y-2 max-h-36 overflow-y-auto">
              {jobs.length === 0 && (
                <p className="text-xs text-vp-muted">No scheduled jobs.</p>
              )}
              {jobs.map((job) => (
                <div
                  key={job.id}
                  className="flex flex-wrap items-center justify-between gap-2 bg-vp-void border border-vp-border rounded-lg px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-semibold">{job.name}</span>{" "}
                    <span className="font-mono text-vp-muted">{job.cronExpr}</span>{" "}
                    <span className="text-vp-muted">→ {job.targetChannel}</span>
                    {!job.enabled && (
                      <span className="ml-1 text-vp-warn font-mono">disabled</span>
                    )}
                    {job.regulatoryMode && (
                      <span className="ml-1 text-vp-verified font-mono">regulatory</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void setCronEnabled(job.id, !job.enabled)}
                      className="text-[10px] text-vp-muted border border-vp-border rounded px-2 py-0.5 cursor-pointer"
                    >
                      {job.enabled ? "disable" : "enable"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void triggerCron(job.id)}
                      className="text-[10px] text-vp-electric border border-vp-electric/50 rounded px-2 py-0.5 cursor-pointer"
                    >
                      run now
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteCron(job.id)}
                      className="text-[10px] text-vp-block border border-vp-block/50 rounded px-2 py-0.5 cursor-pointer"
                    >
                      delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <form onSubmit={(e) => void createCron(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  value={cronName}
                  onChange={(e) => setCronName(e.target.value)}
                  placeholder="Job name"
                  className="bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
                />
                <input
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="Cron expression"
                  className="bg-vp-void border border-vp-border rounded px-3 py-2 text-xs font-mono text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
                />
                <input
                  value={cronChannel}
                  onChange={(e) => setCronChannel(e.target.value)}
                  placeholder="Target channel"
                  className="bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
                />
              </div>
              <input
                value={cronPrompt}
                onChange={(e) => setCronPrompt(e.target.value)}
                placeholder="Prompt to run on schedule"
                className="w-full bg-vp-void border border-vp-border rounded px-3 py-2 text-xs text-vp-text placeholder:text-vp-muted focus:outline-none focus:border-vp-electric"
              />
              <label className="flex items-center gap-2 text-xs text-vp-muted">
                <input
                  type="checkbox"
                  checked={cronRegulatory}
                  onChange={(e) => setCronRegulatory(e.target.checked)}
                />
                Regulatory Mode
              </label>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-vp-deep text-white text-xs font-semibold hover:bg-vp-electric hover:text-vp-void transition cursor-pointer"
              >
                Create job
              </button>
            </form>
          </div>
        </section>
      </main>

      <section className="border-t border-vp-border bg-vp-surface px-5 py-4">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-vp-electric">
            Policy Audit Trail
          </h2>
          <div className="flex items-center gap-3">
            {auditCheck && <span className="text-[11px] text-vp-verified">{auditCheck}</span>}
            <button
              type="button"
              onClick={() => void verifyAudit()}
              className="text-[11px] border border-vp-border rounded px-2 py-1 text-vp-muted hover:text-vp-text cursor-pointer"
            >
              Verify chain
            </button>
            <button
              type="button"
              onClick={() => void refreshAudit()}
              className="text-[11px] border border-vp-border rounded px-2 py-1 text-vp-muted hover:text-vp-text cursor-pointer"
            >
              Refresh
            </button>
          </div>
        </div>
        <div className="space-y-1 max-h-48 overflow-y-auto font-mono text-[11px]">
          {audit.length === 0 && (
            <p className="text-vp-muted">No audit events yet.</p>
          )}
          {audit.map((ev) => (
            <div
              key={ev.id}
              className={`flex flex-wrap gap-2 px-2 py-1 rounded ${
                ev.outcome === "block"
                  ? "bg-vp-block/10 text-vp-block"
                  : ev.outcome === "require_approval"
                    ? "bg-vp-warn/10 text-vp-warn"
                    : "bg-vp-void text-vp-muted"
              }`}
            >
              <span>#{ev.id}</span>
              <span>{ev.timestamp}</span>
              <span className="text-vp-text">{ev.toolName}</span>
              <span>{ev.outcome}</span>
              <span>{ev.hookId}</span>
              {ev.code && <span>{ev.code}</span>}
              {ev.reason && <span className="truncate max-w-[420px]">{ev.reason}</span>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
