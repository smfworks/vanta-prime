import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  MODE_LABELS,
  capabilityHelp,
  capabilityMode,
  matchingPreset,
  postureChanges,
} from "./capabilityGroups.js";
import { ApprovalCard } from "./components/approvals/ApprovalCard.js";
import { keepTabInside, useModalDialog } from "./components/ui/useModalDialog.js";
import { firstTasksFor } from "./firstTasks.js";
import type { GatewayClient } from "./gateway.js";
import type { ApprovalRecord, CapMeta } from "./types.js";
import { buildProviderUpdate, type StoredProviders } from "./wizardProviders.js";
import {
  explainProviderFailure,
  formatWizardError,
  looksLikeRawSecret,
  type WizardStep,
} from "./wizardStorage.js";

export interface WizardCapState {
  enabled: boolean;
  approval: "ask" | "allow";
}

export interface WizardSettings {
  capabilities: Record<string, WizardCapState>;
  regulatory: { enabled: boolean; validatedSources: unknown[] };
  providers?: StoredProviders;
}

export interface WizardProviderEntry {
  id: string;
  label: string;
  kind: string;
  baseUrl: string;
  model: string;
  apiKeyRef?: string;
  secretRef?: string;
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
  { id: 4, label: "First task" },
] as const;

/** Radio value for leaving custom permissions alone. */
const KEEP_CURRENT = "";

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

/** The editable part of a listed provider. */
function toForm(entry: WizardProviderEntry): WizardProviderEntry {
  return {
    id: entry.id,
    label: entry.label,
    kind: entry.kind,
    baseUrl: entry.baseUrl,
    model: entry.model,
    // Some entries only carry secretRef. Showing "none" would erase it on save.
    apiKeyRef: entry.apiKeyRef ?? entry.secretRef ?? "none",
  };
}

function PresetDetails({
  preset,
  settings,
  meta,
}: {
  preset: WizardPreset;
  settings: WizardSettings | null;
  meta: CapMeta[];
}) {
  const allowed = Object.entries(preset.capabilities).filter(([, state]) => state.enabled);
  const changes = settings ? postureChanges(settings, preset) : null;
  return (
    <>
      {allowed.length === 0 ? (
        <span className="mt-2 block text-xs leading-5 text-vp-muted">
          You can chat, but the agent cannot open files, run commands or use the network.
        </span>
      ) : (
        <span className="mt-2 block text-xs leading-5 text-vp-muted">
          {allowed.map(([key, state]) => (
            <span key={key} className="block">
              <strong className="font-semibold text-vp-text">
                {capabilityMode(key, state) === "allow" ? "Without asking:" : "Asks you first:"}
              </strong>{" "}
              {
                capabilityHelp({
                  key,
                  description: meta.find((cap) => cap.key === key)?.description ?? key,
                }).summary
              }
            </span>
          ))}
          <span className="block">Everything else stays off.</span>
        </span>
      )}
      {preset.regulatoryEnabled ? (
        <span className="mt-1 block text-xs leading-5 text-vp-muted">
          Answers may only use validated sources, so add at least one in the next step.
        </span>
      ) : null}
      {changes && changes.capabilities.length > 0 ? (
        <span className="mt-2 block text-xs text-vp-muted">
          Changes:{" "}
          {changes.capabilities
            .map(
              ({ key, from, to }) =>
                `${meta.find((cap) => cap.key === key)?.label ?? key}: ${MODE_LABELS[from]} → ${MODE_LABELS[to]}`
            )
            .join(", ")}
        </span>
      ) : null}
    </>
  );
}

export function OnboardingWizard({
  client,
  settings,
  providers,
  presets,
  meta,
  sourceCount,
  initialStep,
  approvals,
  responding,
  onSettings,
  onSources,
  onApproval,
  onComplete,
  onStartTask,
  onClose,
}: {
  client: GatewayClient | null;
  settings: WizardSettings | null;
  providers: { activeId: string; entries: WizardProviderEntry[] } | null;
  presets: WizardPreset[];
  meta: CapMeta[];
  sourceCount: number;
  /** Where to resume. */
  initialStep: WizardStep;
  approvals: ApprovalRecord[];
  responding: ReadonlySet<string>;
  onSettings: (settings: WizardSettings) => void;
  onSources: (sources: WizardSource[]) => void;
  onApproval: (id: string, approved: boolean) => void;
  /** Setup is finished, although the wizard still offers a first task. */
  onComplete: () => void;
  /** Leaves the wizard for Chat with this prompt ready to send. */
  onStartTask: (prompt: string) => void;
  /** `completed` is false whenever the operator leaves before finishing. */
  onClose: (completed: boolean, step: WizardStep) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useModalDialog(dialogRef);
  const [step, setStep] = useState<WizardStep>(initialStep);
  // Focus the new step's heading, so keyboard and screen reader users start there.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);
  const close = (): void => onClose(step === 4, step);
  /** Edits must survive a background refresh of the provider list. */
  const formTouched = useRef(false);
  /** Identifies the latest test, so an outdated answer is ignored. */
  const testRun = useRef(0);
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [form, setForm] = useState<WizardProviderEntry>(emptyProvider);
  const [providerError, setProviderError] = useState("");
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [providerSaved, setProviderSaved] = useState(false);

  const [selectedPresetId, setSelectedPresetId] = useState(KEEP_CURRENT);
  const [presetSelectionReady, setPresetSelectionReady] = useState(false);
  const [applyingPreset, setApplyingPreset] = useState(false);
  const [presetError, setPresetError] = useState("");

  const [srcTitle, setSrcTitle] = useState("");
  const [srcVersion, setSrcVersion] = useState("1");
  const [srcUri, setSrcUri] = useState("");
  const [srcText, setSrcText] = useState("");
  const [ingesting, setIngesting] = useState(false);
  const [ingestError, setIngestError] = useState("");
  const [ingested, setIngested] = useState<WizardSource | null>(null);

  useEffect(() => {
    if (formTouched.current) return;
    const active =
      providers?.entries.find((entry) => entry.id === providers.activeId) ??
      providers?.entries[0];
    if (!active) return;
    setSelectedProviderId(active.id);
    setForm(toForm(active));
  }, [providers]);

  useEffect(() => {
    if (presetSelectionReady || presets.length === 0 || !settings) return;
    setSelectedPresetId(matchingPreset(settings, presets)?.id ?? KEEP_CURRENT);
    setPresetSelectionReady(true);
  }, [presetSelectionReady, presets, settings]);

  const currentPreset = settings ? matchingPreset(settings, presets) : undefined;
  const selectedPreset = presets.find((item) => item.id === selectedPresetId);
  const tasks = useMemo(() => firstTasksFor(settings?.capabilities), [settings]);
  const otherProviders = (providers?.entries ?? []).filter((entry) => entry.id !== form.id.trim());

  function replaceForm(next: WizardProviderEntry): void {
    formTouched.current = true;
    testRun.current += 1;
    setForm(next);
    setTesting(false);
    setTestResult(null);
    setProviderSaved(false);
    setProviderError("");
  }

  function updateForm(patch: Partial<WizardProviderEntry>): void {
    replaceForm({ ...form, ...patch });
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
    const run = ++testRun.current;
    setTesting(true);
    setTestResult(null);
    setProviderError("");
    try {
      const result = await client.request<ProviderTestResult>("providers.test", {
        kind: form.kind,
        baseUrl: form.baseUrl,
        model: form.model,
        apiKeyRef,
      });
      if (run !== testRun.current) return;
      setTestResult(result);
      if (!result.ok) {
        setProviderError(explainProviderFailure(result.error ?? "Provider test failed."));
      }
    } catch (err: unknown) {
      if (run !== testRun.current) return;
      const message = err instanceof Error ? err.message : "Provider test failed.";
      setProviderError(explainProviderFailure(message));
      setTestResult({
        ok: false,
        latencyMs: 0,
        model: form.model,
        error: message,
      });
    } finally {
      if (run === testRun.current) setTesting(false);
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
      // Read the stored settings first: the update replaces every entry, so
      // working from a stale or partial copy would drop configuration.
      const stored = await client.request<WizardSettings>("settings.get");
      const next = await client.request<WizardSettings>("settings.update", {
        providers: buildProviderUpdate(stored.providers, {
          id: form.id.trim(),
          label: form.label.trim(),
          kind: form.kind,
          baseUrl: form.baseUrl.trim(),
          model: form.model.trim(),
          apiKeyRef,
        }),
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

  /** Saves the chosen preset, or continues when nothing would change. */
  async function continueFromPosture(): Promise<void> {
    if (!client || !settings) return;
    const changes = selectedPreset ? postureChanges(settings, selectedPreset) : null;
    if (!selectedPreset || (changes?.capabilities.length === 0 && !changes.regulatory)) {
      setStep(3);
      return;
    }
    setApplyingPreset(true);
    setPresetError("");
    try {
      const next = await client.request<WizardSettings>("settings.update", {
        capabilities: selectedPreset.capabilities,
        regulatory: { enabled: selectedPreset.regulatoryEnabled },
      });
      onSettings(next);
      setStep(3);
    } catch (err: unknown) {
      setPresetError(
        err instanceof Error ? err.message : "Unable to apply posture preset."
      );
    } finally {
      setApplyingPreset(false);
    }
  }

  function completeSetup(): void {
    onComplete();
    setStep(4);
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
    <dialog
      ref={dialogRef}
      aria-label="Setup Wizard"
      onKeyDown={(event) => {
        keepTabInside(event);
        // The page behind the wizard also listens for Escape.
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        // Closing the file picker sends a cancel event through here as well.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }}
      onClose={() => {
        // Browsers may force a modal shut on repeated Escape.
        if (!dialogRef.current?.open) close();
      }}
      className="m-auto max-h-[92vh] w-[min(48rem,calc(100vw-1.5rem))] max-w-none flex-col overflow-hidden rounded-3xl border border-vp-border bg-vp-surface p-0 text-vp-text backdrop:bg-black/60 open:flex"
    >
        <div className="flex items-start justify-between gap-3 border-b border-vp-border/70 px-5 py-4 sm:px-6">
          <div>
            <div className="text-xs font-semibold text-vp-electric">
              First-run setup
            </div>
            <h2 className="mt-1 text-lg font-semibold tracking-tight">
              Setup Wizard
            </h2>
            <p className="mt-1 text-xs leading-5 text-vp-muted">
              Connect a model, choose what the agent may do, and start a first task. You
              can leave at any point and resume later.
            </p>
          </div>
          <button
            type="button"
            aria-label="Dismiss setup wizard"
            onClick={close}
            className="vp-button-ghost cursor-pointer rounded-lg px-3 py-1.5 text-xs"
          >
            Close
          </button>
        </div>

        <ol className="flex gap-2 border-b border-vp-border/60 px-5 py-3 sm:px-6">
          {STEPS.map((item) => (
            <li
              key={item.id}
              aria-current={step === item.id ? "step" : undefined}
              className={`flex-1 rounded-full border px-3 py-1.5 text-center text-xs ${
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
                <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
                  Connect a model provider
                </h3>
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
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
                    Existing provider
                  </span>
                  <select
                    value={selectedProviderId}
                    id="wizard-provider-existing"
                    onChange={(e) => {
                      const next = providers.entries.find(
                        (entry) => entry.id === e.target.value
                      );
                      setSelectedProviderId(e.target.value);
                      replaceForm(next ? toForm(next) : { ...emptyProvider(), id: "", label: "" });
                    }}
                    className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                  >
                    {providers.entries.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.label} ({entry.id})
                      </option>
                    ))}
                    <option value="">Add a new provider…</option>
                  </select>
                  {otherProviders.length > 0 ? (
                    <span className="mt-1 block text-xs leading-5 text-vp-muted">
                      Saving changes only this provider.{" "}
                      {otherProviders.length === 1
                        ? "The other one stays as it is."
                        : `The other ${otherProviders.length} stay as they are.`}
                    </span>
                  ) : null}
                </label>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
                    Kind
                  </span>
                  <select
                    id="wizard-provider-kind"
                    value={form.kind}
                    onChange={(e) =>
                      updateForm({
                        kind: e.target.value,
                      })
                    }
                    className="vp-control w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="openai-compatible">openai-compatible</option>
                    <option value="mock">mock</option>
                    {form.kind !== "openai-compatible" && form.kind !== "mock" ? (
                      <option value={form.kind}>{form.kind}</option>
                    ) : null}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                  <span className="mb-1 block text-xs font-semibold text-vp-muted">
                    API key reference
                  </span>
                  <input
                    id="wizard-provider-api-key-ref"
                    value={form.apiKeyRef ?? "none"}
                    onChange={(e) => updateForm({ apiKeyRef: e.target.value })}
                    placeholder="env:NAME, file:PATH, or none"
                    className="vp-control w-full rounded-lg px-3 py-2 font-mono text-xs"
                  />
                  <span className="mt-1 block text-xs leading-5 text-vp-muted">
                    Example: env:VANTA_LLM_API_KEY or file:~/.config/vanta/provider.key.
                    Secret files must be mode 0600.
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void testConnection()}
                  disabled={testing || !form.id.trim() || !form.model.trim()}
                  className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs font-medium disabled:cursor-not-allowed"
                >
                  {testing ? "Testing…" : "Test connection"}
                </button>
                <span role="status" data-provider-test={testResult ? (testResult.ok ? "ok" : "failed") : ""}>
                  {testResult ? (
                    <span
                      className={`rounded-full border px-2.5 py-1 text-xs ${
                        testResult.ok
                          ? "border-vp-verified/40 bg-vp-verified/[0.07] text-vp-verified"
                          : "border-vp-block/40 bg-vp-block/[0.07] text-vp-block"
                      }`}
                    >
                      {!testResult.ok
                        ? "Not connected"
                        : form.kind === "mock"
                          ? "Ready · nothing to connect to"
                          : `Connected · answered in ${testResult.latencyMs} ms`}
                    </span>
                  ) : null}
                </span>
              </div>
              {testResult?.ok ? (
                <p className="text-xs leading-5 text-vp-muted">
                  {form.kind === "mock"
                    ? "The mock provider returns canned replies. Use it to explore the console, then connect a real model."
                    : `The provider answered. If “${testResult.model}” is not a model it offers, your first message will say so.`}
                </p>
              ) : null}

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
                <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
                  Choose what the agent may do
                </h3>
                <p className="mt-1 text-xs leading-5 text-vp-muted">
                  “Asks you first” means that nothing happens until you approve that single
                  action. You can change every permission later in Settings.
                </p>
              </div>
              <fieldset className="grid grid-cols-1 gap-3">
                <legend className="sr-only">Security posture</legend>
                {(currentPreset ? presets : [null, ...presets]).map((preset) => {
                  const id = preset?.id ?? KEEP_CURRENT;
                  const selected = id === selectedPresetId;
                  return (
                    <label
                      key={id || "keep-current"}
                      data-wizard-preset={id || "keep-current"}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-left transition focus-within:ring-2 focus-within:ring-vp-electric/60 ${
                        selected
                          ? "border-vp-electric/45 bg-vp-electric/[0.07]"
                          : "border-vp-border/80 bg-vp-void/35 hover:border-vp-electric/25"
                      }`}
                    >
                      <input
                        type="radio"
                        name="wizard-posture"
                        className="mt-1 shrink-0"
                        checked={selected}
                        aria-label={preset?.label ?? "Keep my current permissions"}
                        aria-describedby={`wizard-posture-${id || "keep"}`}
                        onChange={() => setSelectedPresetId(id)}
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold">
                          {preset?.label ?? "Keep my current permissions"}
                          {preset && preset === currentPreset ? (
                            <span className="ml-2 text-xs font-normal text-vp-muted">In use</span>
                          ) : null}
                        </span>
                        <span id={`wizard-posture-${id || "keep"}`} className="block">
                          {preset ? (
                            <PresetDetails preset={preset} settings={settings} meta={meta} />
                          ) : (
                            <span className="mt-2 block text-xs leading-5 text-vp-muted">
                              Your permissions match no preset. Choosing one below replaces them.
                            </span>
                          )}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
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
                <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
                  Add a first validated source (optional)
                </h3>
                <p className="mt-1 text-xs leading-5 text-vp-muted">
                  A validated source is a document the agent can quote with proof of where it
                  came from. Regulatory Mode needs one. Otherwise, complete setup without it.
                </p>
              </div>

              {ingested ? (
                <div className="rounded-xl border border-vp-verified/30 bg-vp-verified/[0.06] p-4">
                  <div className="text-xs font-semibold text-vp-verified">
                    Source ingested
                  </div>
                  <div className="mt-2 font-mono text-xs text-vp-text">
                    {ingested.id} · sha256 {ingested.sha256.slice(0, 12)}…
                  </div>
                </div>
              ) : (
                <form className="space-y-3" onSubmit={(e) => void ingestSource(e)}>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                      <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                      <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                      <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                      <span className="mb-1 block text-xs font-semibold text-vp-muted">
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
                        <ApprovalCard
                          key={apr.id}
                          approval={apr}
                          responding={responding.has(apr.id)}
                          onRespond={onApproval}
                        />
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

          {step === 4 ? (
            <div className="space-y-4">
              <div>
                <h3 ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
                  Setup is complete. Try a first task
                </h3>
                <p className="mt-1 text-xs leading-5 text-vp-muted">
                  Choose one to open Chat with the message filled in. Nothing is sent until
                  you press Send.
                </p>
              </div>
              {settings?.regulatory.enabled && sourceCount === 0 ? (
                <p className="text-xs leading-5 text-vp-warn">
                  Regulatory Mode is on, but there are no validated sources to cite. Go back and
                  add one first, or answers will be blocked.
                </p>
              ) : null}
              <ul className="grid grid-cols-1 gap-3">
                {tasks.map((task) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      data-first-task={task.id}
                      disabled={!task.ready}
                      onClick={() => onStartTask(task.prompt)}
                      className="w-full cursor-pointer rounded-xl border border-vp-border/80 bg-vp-void/35 p-4 text-left transition enabled:hover:border-vp-electric/45 disabled:cursor-not-allowed"
                    >
                      <span className="block text-sm font-semibold">{task.title}</span>
                      <span className="mt-1 block text-xs leading-5 text-vp-muted">
                        {task.ready
                          ? task.description
                          : `Needs “${task.capability?.label}”, which is off. Turn it on in the Posture step or in Settings.`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-vp-border/70 bg-vp-void/40 px-5 py-3 sm:px-6">
          {step === 1 ? (
            <span className="text-xs text-vp-muted">Test the provider before saving.</span>
          ) : (
            <button
              type="button"
              onClick={() => setStep((step - 1) as WizardStep)}
              className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs"
            >
              Back
            </button>
          )}
          <div className="flex gap-2">
            {step < 4 ? (
              <button
                type="button"
                onClick={() => onClose(false, step)}
                className="vp-button-ghost cursor-pointer rounded-lg px-3 py-2 text-xs"
              >
                Skip for now
              </button>
            ) : null}
            {step === 1 ? (
              <button
                type="submit"
                form="wizard-provider-form"
                disabled={savingProvider || !testResult?.ok}
                className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
              >
                {savingProvider ? "Saving…" : "Save and continue"}
              </button>
            ) : null}
            {step === 2 ? (
              <button
                type="button"
                onClick={() => void continueFromPosture()}
                disabled={applyingPreset || !presetSelectionReady}
                className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed"
              >
                {applyingPreset ? "Applying…" : "Apply and continue"}
              </button>
            ) : null}
            {step === 3 ? (
              <button
                type="button"
                onClick={completeSetup}
                className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold"
              >
                Complete setup
              </button>
            ) : null}
            {step === 4 ? (
              <button
                type="button"
                onClick={() => onClose(true, step)}
                className="vp-button-primary cursor-pointer rounded-lg px-4 py-2 text-xs font-semibold"
              >
                Finish
              </button>
            ) : null}
          </div>
        </div>
    </dialog>
  );
}
