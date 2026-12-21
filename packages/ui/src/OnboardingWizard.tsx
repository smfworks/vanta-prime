import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { GatewayClient } from "./gateway.js";
import {
  formatWizardError,
  looksLikeRawSecret,
} from "./wizardStorage.js";

export interface WizardCapState {
  enabled: boolean;
  approval: "ask" | "allow";
}

export interface WizardSettings {
  capabilities: Record<string, WizardCapState>;
  regulatory: { enabled: boolean; validatedSources: unknown[] };
  providers?: {
    activeId?: string;
    entries?: WizardProviderEntry[];
  };
}

export interface WizardProviderEntry {
  id: string;
  label: string;
  kind: "openai-compatible" | "mock";
  baseUrl: string;
  model: string;
  apiKeyRef?: string;
  secretStatus?: string;
}

export interface WizardPreset {
  id: string;
  label: string;
  summary: string;
  regulatoryEnabled: boolean;
  capabilities: Record<string, WizardCapState>;
}

export interface WizardSource {
  id: string;
  title: string;
  uri: string;
  version: string;
  sha256: string;
  approvedBy: string;
  approvedAt: string;
}

export interface WizardApproval {
  id: string;
  toolName: string;
  summary: string;
  riskLevel: "medium" | "high";
}

interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  error?: string;
}

interface IngestResult {
  source: WizardSource;
  chunkCount: number;
  sources: WizardSource[];
}

const STEPS = [
  { id: 1, label: "Provider" },
  { id: 2, label: "Posture" },
  { id: 3, label: "Source" },
] as const;

function emptyProvider(): WizardProviderEntry {
  return {
    id: "local-model",
    label: "Local model",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "llama3.3",
    apiKeyRef: "none",
  };
}

function matchingPresetId(
  presets: WizardPreset[],
  settings: WizardSettings | null
): string {
  if (!settings) return presets[0]?.id ?? "locked-down";
  for (const preset of presets) {
    const capabilitiesMatch = Object.entries(preset.capabilities).every(
      ([key, state]) => {
        const current = settings.capabilities[key];
        if (!current || current.enabled !== state.enabled) return false;
        if (state.enabled && current.approval !== "ask") return false;
        return true;
      }
    );
    if (
      capabilitiesMatch &&
      !!settings.regulatory.enabled === preset.regulatoryEnabled
    ) {
      return preset.id;
    }
  }
  return presets[0]?.id ?? "locked-down";
}

function capabilityDiff(
  preset: WizardPreset,
  current: WizardSettings | null
): string[] {
  const lines: string[] = [];
  const keys = Object.keys(preset.capabilities);
  for (const key of keys) {
    const next = preset.capabilities[key];
    const prev = current?.capabilities[key];
    if (!next) continue;
    if (!prev || prev.enabled !== next.enabled || (next.enabled && prev.approval !== next.approval)) {
      if (next.enabled) {
        lines.push(`${key}: ON (${next.approval})`);
      } else if (prev?.enabled) {
        lines.push(`${key}: OFF`);
      }
    }
  }
  const currentRegulatory = !!current?.regulatory.enabled;
  if (currentRegulatory !== preset.regulatoryEnabled) {
    lines.push(
      `regulatory.enabled: ${preset.regulatoryEnabled ? "on" : "off"}`
    );
  }
  if (lines.length === 0) {
    const enabled = keys.filter((key) => preset.capabilities[key]?.enabled);
    if (enabled.length === 0) {
      lines.push("All capabilities stay OFF. Regulatory Mode stays off.");
    } else {
      for (const key of enabled) {
        lines.push(`${key}: ON (ask)`);
      }
      lines.push(
        `regulatory.enabled: ${preset.regulatoryEnabled ? "on" : "off"}`
      );
    }
  }
  return lines;
}

export function OnboardingWizard({
  client,
  settings,
  providers,
  presets,
  approvals,
  onSettings,
  onSources,
  onApproval,
  onClose,
}: {
  client: GatewayClient | null;
  settings: WizardSettings | null;
  providers: { activeId: string; entries: WizardProviderEntry[] } | null;
  presets: WizardPreset[];
  approvals: WizardApproval[];
  onSettings: (settings: WizardSettings) => void;
  onSources: (sources: WizardSource[]) => void;
  onApproval: (id: string, approved: boolean) => Promise<void>;
  onClose: (completed: boolean) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [form, setForm] = useState<WizardProviderEntry>(emptyProvider);
  const [providerError, setProviderError] = useState("");
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [providerSaved, setProviderSaved] = useState(false);

  const [selectedPresetId, setSelectedPresetId] = useState("locked-down");
  const [presetSelectionReady, setPresetSelectionReady] = useState(false);
  const [applyingPreset, setApplyingPreset] = useState(false);
  const [presetError, setPresetError] = useState("");
  const [presetApplied, setPresetApplied] = useState(false);

  const [srcTitle, setSrcTitle] = useState("");
  const [srcVersion, setSrcVersion] = useState("1");
  const [srcUri, setSrcUri] = useState("");
  const [srcText, setSrcText] = useState("");
  const [ingesting, setIngesting] = useState(false);
  const [ingestError, setIngestError] = useState("");
  const [ingested, setIngested] = useState<WizardSource | null>(null);

  useEffect(() => {
    const active =
      providers?.entries.find((entry) => entry.id === providers.activeId) ??
      providers?.entries[0];
    if (!active) return;
    setSelectedProviderId(active.id);
    setForm({
      id: active.id,
      label: active.label,
      kind: active.kind,
      baseUrl: active.baseUrl,
      model: active.model,
      apiKeyRef: active.apiKeyRef ?? "none",
    });
  }, [providers]);

  useEffect(() => {
    if (presetSelectionReady || presets.length === 0) return;
    setSelectedPresetId(matchingPresetId(presets, settings));
    setPresetSelectionReady(true);
  }, [presetSelectionReady, presets, settings]);

  const selectedPreset = useMemo(
    () => presets.find((item) => item.id === selectedPresetId) ?? presets[0],
    [presets, selectedPresetId]
  );

  function updateForm(patch: Partial<WizardProviderEntry>): void {
    setForm((prev) => ({ ...prev, ...patch }));
    setTestResult(null);
    setProviderSaved(false);
    setProviderError("");
  }

  async function testConnection(): Promise<void> {
    if (!client) return;
    const apiKeyRef = (form.apiKeyRef ?? "none").trim() || "none";
    if (looksLikeRawSecret(apiKeyRef)) {
      setProviderError(
        "SECRET_REF_REQUIRED: store a secret reference such as env:NAME, file:PATH, or none. Raw API keys are never saved."
      );
      setTestResult(null);
      return;
    }
    setTesting(true);
    setProviderError("");
    try {
      const result = await client.request<ProviderTestResult>("providers.test", {
        kind: form.kind,
        baseUrl: form.baseUrl,
        model: form.model,
        apiKeyRef,
      });
      setTestResult(result);
      if (!result.ok) {
        setProviderError(
          formatWizardError(result.error ?? "Provider test failed.")
        );
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Provider test failed.";
      setProviderError(formatWizardError(message));
      setTestResult({
        ok: false,
        latencyMs: 0,
        model: form.model,
        error: message,
      });
    } finally {
      setTesting(false);
    }
  }

  async function saveProvider(): Promise<boolean> {
    if (!client) return false;
    const apiKeyRef = (form.apiKeyRef ?? "none").trim() || "none";
    if (looksLikeRawSecret(apiKeyRef)) {
      setProviderError(
        "SECRET_REF_REQUIRED: store a secret reference such as env:NAME, file:PATH, or none. Raw API keys are never saved."
      );
      return false;
    }
    if (!testResult?.ok) {
      setProviderError("Run a successful connection test before saving.");
      return false;
    }
    setSavingProvider(true);
    setProviderError("");
    try {
      const entry: WizardProviderEntry = {
        id: form.id.trim(),
        label: form.label.trim(),
        kind: form.kind,
        baseUrl: form.kind === "mock" ? form.baseUrl.trim() : form.baseUrl.trim(),
        model: form.model.trim(),
        ...(apiKeyRef !== "none" ? { apiKeyRef } : {}),
      };
      const existing = providers?.entries ?? settings?.providers?.entries ?? [];
      const entries = [
        ...existing.filter((item) => item.id !== entry.id),
        entry,
      ].map((item) => ({
        id: item.id,
        label: item.label,
        kind: item.kind,
        baseUrl: item.baseUrl,
        model: item.model,
        ...(item.apiKeyRef && item.apiKeyRef !== "none"
          ? { apiKeyRef: item.apiKeyRef }
          : {}),
      }));
      const next = await client.request<WizardSettings>("settings.update", {
        providers: {
          activeId: entry.id,
          entries,
        },
      });
      onSettings(next);
      setProviderSaved(true);
      return true;
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Unable to save provider settings.";
      setProviderError(formatWizardError(message));
      return false;
    } finally {
      setSavingProvider(false);
    }
  }

  async function continueFromProvider(e: FormEvent): Promise<void> {
    e.preventDefault();
    const saved = providerSaved || (await saveProvider());
    if (saved) setStep(2);
  }

  async function applyPreset(): Promise<boolean> {
    if (!client || !selectedPreset) return false;
    setApplyingPreset(true);
    setPresetError("");
    try {
      const next = await client.request<WizardSettings>("settings.update", {
        capabilities: selectedPreset.capabilities,
        regulatory: { enabled: selectedPreset.regulatoryEnabled },
      });
      onSettings(next);
      setPresetApplied(true);
      return true;
    } catch (err: unknown) {
      setPresetError(
        err instanceof Error ? err.message : "Unable to apply posture preset."
      );
      return false;
    } finally {
      setApplyingPreset(false);
    }
  }

  async function continueFromPosture(): Promise<void> {
    const applied = presetApplied || (await applyPreset());
    if (applied) setStep(3);
  }

  async function ingestSource(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!client) return;
    setIngesting(true);
    setIngestError("");
    try {
      const result = await client.request<IngestResult>("sources.ingest", {
        title: srcTitle,
        text: srcText,
        uri: srcUri || undefined,
        version: srcVersion || undefined,
      });
      setIngested(result.source);
      onSources(result.sources);
    } catch (err: unknown) {
      setIngestError(
        err instanceof Error ? err.message : "Source ingest failed."
      );
    } finally {
      setIngesting(false);
    }
  }

  async function loadSourceFile(file: File | undefined): Promise<void> {
    if (!file) return;
    const text = await file.text();
    setSrcText(text);
    if (!srcTitle.trim()) {
      setSrcTitle(file.name.replace(/\.[^.]+$/, "") || file.name);
    }
    if (!srcUri.trim()) {
      setSrcUri(file.name);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-vp-void/75 p-3 backdrop-blur-md sm:items-center sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Setup Wizard"
        className="vp-panel vp-panel-electric vp-panel-top-line relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-vp-border/70 px-5 py-4 sm:px-6">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.22em] text-vp-electric">
              First-run setup
            </div>
            <h2 className="mt-1 text-lg font-semibold tracking-tight">
              Setup Wizard
            </h2>
            <p className="mt-1 text-xs leading-5 text-vp-muted">
              Connect a model, choose a posture, and optionally register a first
              validated source. You can reopen this wizard anytime.
            </p>
          </div>
          <button
            type="button"
            aria-label="Dismiss setup wizard"
            onClick={() => onClose(false)}
            className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-xs"
          >
            Dismiss
          </button>
        </div>

        <ol className="flex gap-2 border-b border-vp-border/60 px-5 py-3 sm:px-6">
          {STEPS.map((item) => (
            <li
              key={item.id}
              className={`flex-1 rounded-full border px-3 py-1.5 text-center font-mono text-[10px] uppercase tracking-[0.14em] ${
                step === item.id
                  ? "border-vp-electric/40 bg-vp-electric/10 text-vp-electric"
                  : step > item.id
                    ? "border-vp-verified/30 bg-vp-verified/[0.07] text-vp-verified"
                    : "border-vp-border/80 text-vp-muted"
              }`}
            >
              {item.id}. {item.label}
            </li>
          ))}
        </ol>

        <div className="vp-scroll min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {step === 1 ? (
            <form
              id="wizard-provider-form"
              className="space-y-4"
              onSubmit={(e) => void continueFromProvider(e)}
            >
              <div>
                <h3 className="text-sm font-semibold">Connect a model provider</h3>
                <p className="mt-1 text-xs leading-5 text-vp-muted">
                  Choose an existing provider or add a new one. API keys are never
                  stored in settings.json. Use{" "}
                  <code className="font-mono text-vp-electric">env:NAME</code>,{" "}
                  <code className="font-mono text-vp-electric">file:PATH</code>, or{" "}
                  <code className="font-mono text-vp-electric">none</code>.
                </p>
              </div>

              {providers && providers.entries.length > 0 ? (
                <label className="block">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    Existing provider
                  </span>
                  <select
                    value={selectedProviderId}
                    onChange={(e) => {
                      const next = providers.entries.find(
                        (entry) => entry.id === e.target.value
                      );
                      setSelectedProviderId(e.target.value);
                      if (next) {
                        setForm({
                          id: next.id,
                          label: next.label,
                          kind: next.kind,
                          baseUrl: next.baseUrl,
                          model: next.model,
                          apiKeyRef: next.apiKeyRef ?? "none",
                        });
                        setTestResult(null);
                        setProviderSaved(false);
                      }
                    }}
                    className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                  >
                    {providers.entries.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.label} ({entry.id})
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    Provider id
                  </span>
                  <input
                    id="wizard-provider-id"
                    value={form.id}
                    onChange={(e) => updateForm({ id: e.target.value })}
                    className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    Label
                  </span>
                  <input
                    id="wizard-provider-label"
                    value={form.label}
                    onChange={(e) => updateForm({ label: e.target.value })}
                    className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    Kind
                  </span>
                  <select
                    id="wizard-provider-kind"
                    value={form.kind}
                    onChange={(e) =>
                      updateForm({
                        kind: e.target.value as WizardProviderEntry["kind"],
                      })
                    }
                    className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="openai-compatible">openai-compatible</option>
                    <option value="mock">mock</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    Model
                  </span>
                  <input
                    id="wizard-provider-model"
                    value={form.model}
                    onChange={(e) => updateForm({ model: e.target.value })}
                    className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    Base URL
                  </span>
                  <input
                    id="wizard-provider-base-url"
                    value={form.baseUrl}
                    onChange={(e) => updateForm({ baseUrl: e.target.value })}
                    placeholder="http://127.0.0.1:11434/v1"
                    className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                    API key reference
                  </span>
                  <input
                    id="wizard-provider-api-key-ref"
                    value={form.apiKeyRef ?? "none"}
                    onChange={(e) => updateForm({ apiKeyRef: e.target.value })}
                    placeholder="env:NAME, file:PATH, or none"
                    className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                  <span className="mt-1 block text-[11px] leading-5 text-vp-muted">
                    Example: env:VANTA_LLM_API_KEY or file:~/.config/vanta/provider.key.
                    Secret files must be mode 0600.
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void testConnection()}
                  disabled={testing || !form.model.trim()}
                  className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs font-medium disabled:cursor-not-allowed"
                >
                  {testing ? "Testing…" : "Test connection"}
                </button>
                {testResult ? (
                  <span
                    className={`rounded-full border px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider ${
                      testResult.ok
                        ? "border-vp-verified/40 bg-vp-verified/[0.07] text-vp-verified"
                        : "border-vp-block/40 bg-vp-block/[0.07] text-vp-block"
                    }`}
                  >
                    {testResult.ok ? "PASS" : "FAIL"} · {testResult.latencyMs} ms ·{" "}
                    {testResult.model}
                  </span>
                ) : null}
              </div>

              {providerError ? (
                <p role="alert" className="text-xs leading-5 text-vp-block">
                  {providerError}
                </p>
              ) : null}
            </form>
          ) : null}

          {step === 2 ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">Choose a security posture</h3>
                <p className="mt-1 text-xs leading-5 text-vp-muted">
                  Each preset is a named set of existing capability toggles.
                  Enabled capabilities stay in ask mode, and high-risk selectors
                  remain off.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3">
                {presets.map((preset) => {
                  const selected = preset.id === selectedPreset?.id;
                  const diff = capabilityDiff(preset, settings);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setSelectedPresetId(preset.id);
                        setPresetApplied(false);
                      }}
                      className={`rounded-xl border p-4 text-left transition ${
                        selected
                          ? "border-vp-electric/45 bg-vp-electric/[0.07]"
                          : "border-vp-border/80 bg-vp-void/35 hover:border-vp-electric/25"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-semibold">{preset.label}</div>
                        <span className="font-mono text-[10px] uppercase tracking-wider text-vp-muted">
                          {preset.id}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-5 text-vp-muted">
                        {preset.summary}
                      </p>
                      <ul className="mt-3 space-y-1 font-mono text-[10px] text-vp-muted">
                        {diff.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    </button>
                  );
                })}
              </div>
              {presetError ? (
                <p role="alert" className="text-xs leading-5 text-vp-block">
                  {presetError}
                </p>
              ) : null}
            </div>
          ) : null}

          {step === 3 ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">
                  Optional first validated source
                </h3>
                <p className="mt-1 text-xs leading-5 text-vp-muted">
                  Paste or load a text, Markdown, or JSON source. Ingest writes
                  through the policy gate and records SHA-256 provenance. You can
                  skip this step.
                </p>
              </div>

              {ingested ? (
                <div className="rounded-xl border border-vp-verified/30 bg-vp-verified/[0.06] p-4">
                  <div className="text-xs font-semibold text-vp-verified">
                    Source ingested
                  </div>
                  <div className="mt-2 font-mono text-[11px] text-vp-text">
                    {ingested.id} · sha256 {ingested.sha256.slice(0, 12)}…
                  </div>
                </div>
              ) : (
                <form className="space-y-3" onSubmit={(e) => void ingestSource(e)}>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                        Title
                      </span>
                      <input
                        id="wizard-source-title"
                        value={srcTitle}
                        onChange={(e) => setSrcTitle(e.target.value)}
                        className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                        Version
                      </span>
                      <input
                        id="wizard-source-version"
                        value={srcVersion}
                        onChange={(e) => setSrcVersion(e.target.value)}
                        className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                      />
                    </label>
                    <label className="block sm:col-span-2">
                      <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                        Location
                      </span>
                      <input
                        id="wizard-source-uri"
                        value={srcUri}
                        onChange={(e) => setSrcUri(e.target.value)}
                        placeholder="Optional URI or filename"
                        className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                      />
                    </label>
                    <label className="block sm:col-span-2">
                      <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                        Load a file
                      </span>
                      <input
                        id="wizard-source-file"
                        type="file"
                        accept=".txt,.md,.markdown,.json,text/plain,text/markdown,application/json"
                        onChange={(e) => void loadSourceFile(e.target.files?.[0])}
                        className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                      />
                    </label>
                    <label className="block sm:col-span-2">
                      <span className="mb-1 block text-[9px] font-semibold uppercase tracking-[0.16em] text-vp-muted/75">
                        Content
                      </span>
                      <textarea
                        id="wizard-source-text"
                        value={srcText}
                        onChange={(e) => setSrcText(e.target.value)}
                        rows={5}
                        className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                      />
                    </label>
                  </div>
                  {ingestError ? (
                    <p role="alert" className="text-xs leading-5 text-vp-block">
                      {ingestError}
                    </p>
                  ) : null}
                  {approvals.length > 0 ? (
                    <div className="space-y-2 rounded-xl border border-vp-warn/30 bg-vp-warn/[0.05] p-3">
                      <div className="text-xs font-semibold text-vp-warn">
                        Approval needed to ingest
                      </div>
                      {approvals.map((apr) => (
                        <div
                          key={apr.id}
                          className="rounded-lg border border-vp-warn/20 bg-vp-void/40 p-3"
                        >
                          <div className="font-mono text-[11px]">{apr.toolName}</div>
                          <div className="mt-1 text-[11px] text-vp-muted">
                            {apr.summary}
                          </div>
                          <div className="mt-2 flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => void onApproval(apr.id, false)}
                              className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-xs"
                            >
                              Deny
                            </button>
                            <button
                              type="button"
                              onClick={() => void onApproval(apr.id, true)}
                              className="cursor-pointer rounded-lg border border-vp-verified/50 bg-vp-verified/15 px-3 py-1.5 text-xs font-semibold text-vp-verified"
                            >
                              Approve
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <button
                    type="submit"
                    disabled={ingesting || !srcTitle.trim() || !srcText.trim()}
                    className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs font-medium disabled:cursor-not-allowed"
                  >
                    {ingesting ? "Ingesting…" : "Ingest source"}
                  </button>
                </form>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-vp-border/70 bg-vp-void/40 px-5 py-3 sm:px-6">
          {step === 1 ? (
            <>
              <span className="text-[11px] text-vp-muted">
                Test the provider before saving.
              </span>
              <button
                type="submit"
                form="wizard-provider-form"
                disabled={savingProvider || !testResult?.ok}
                className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
              >
                {savingProvider ? "Saving…" : "Save and continue"}
              </button>
            </>
          ) : null}
          {step === 2 ? (
            <>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs"
              >
                Back
              </button>
              <button
                type="button"
                onClick={() => void continueFromPosture()}
                disabled={applyingPreset || !selectedPreset}
                className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
              >
                {applyingPreset ? "Applying…" : "Apply and continue"}
              </button>
            </>
          ) : null}
          {step === 3 ? (
            <>
              <button
                type="button"
                onClick={() => setStep(2)}
                className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs"
              >
                Back
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onClose(true)}
                  className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs"
                >
                  Skip for now
                </button>
                <button
                  type="button"
                  onClick={() => onClose(true)}
                  className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold"
                >
                  Complete setup
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
