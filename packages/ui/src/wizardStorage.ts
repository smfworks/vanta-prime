/** Written by earlier versions, which did not tell skipping from finishing. */
const LEGACY_DISMISSED_KEY = "vanta.wizardDismissed";
export const WIZARD_PROGRESS_KEY = "vanta.setupProgress";

export type WizardStep = 1 | 2 | 3 | 4;

/** Skipping remembers the step, so that setup can be resumed there. */
export type WizardProgress = { status: "completed" } | { status: "skipped"; step: WizardStep };

export function parseWizardProgress(value: string | null): WizardProgress | null {
  if (value === "completed") return { status: "completed" };
  const step = /^skipped:([123])$/.exec(value ?? "")?.[1];
  return step ? { status: "skipped", step: Number(step) as WizardStep } : null;
}

/** Null means that setup was neither finished nor skipped in this browser. */
export function readWizardProgress(): WizardProgress | null {
  for (const store of ["localStorage", "sessionStorage"] as const) {
    try {
      const progress = parseWizardProgress(window[store].getItem(WIZARD_PROGRESS_KEY));
      if (progress) return progress;
      if (window[store].getItem(LEGACY_DISMISSED_KEY) === "1") return { status: "skipped", step: 1 };
    } catch {
      // Storage can be unavailable in restricted browser contexts.
    }
  }
  return null;
}

export function writeWizardProgress(progress: WizardProgress): void {
  const value = progress.status === "completed" ? "completed" : `skipped:${progress.step}`;
  for (const store of ["localStorage", "sessionStorage"] as const) {
    try {
      window[store].setItem(WIZARD_PROGRESS_KEY, value);
    } catch {
      // Storage can be unavailable in restricted browser contexts.
    }
  }
}

/** Closing a wizard that was reopened after setup finished does not undo that. */
export function nextWizardProgress(
  current: WizardProgress | null,
  completed: boolean,
  step: WizardStep
): WizardProgress {
  if (completed || current?.status === "completed") return { status: "completed" };
  return { status: "skipped", step };
}

export function looksLikeRawSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "none") return false;
  if (trimmed.startsWith("env:") || trimmed.startsWith("file:")) return false;
  return true;
}

export function needsProviderOnboarding(settings: {
  providers?: {
    activeId?: string;
    entries?: Array<{
      id?: string;
      kind?: string;
      baseUrl?: string;
      model?: string;
      apiKeyRef?: string;
    }>;
  };
} | null): boolean {
  const providers = settings?.providers;
  if (!providers?.activeId || !providers.entries || providers.entries.length === 0) {
    return true;
  }
  if (providers.entries.length !== 1) return false;
  const entry = providers.entries[0];
  if (!entry) return true;
  return (
    providers.activeId === "local-default" &&
    entry.id === "local-default" &&
    (entry.kind ?? "openai-compatible") === "openai-compatible" &&
    (entry.baseUrl ?? "") === "http://127.0.0.1:11434/v1" &&
    entry.model === "llama3.3" &&
    (entry.apiKeyRef === undefined ||
      entry.apiKeyRef === "" ||
      entry.apiKeyRef === "none")
  );
}

export function formatWizardError(message: string): string {
  if (message.includes("SECRET_REF_REQUIRED")) {
    return "SECRET_REF_REQUIRED: store a secret reference such as env:NAME, file:PATH, or none. Raw API keys are never saved.";
  }
  if (message.includes("SECRET_FILE_PERMISSIONS") || message.includes("invalid_perms")) {
    return "SECRET_FILE_PERMISSIONS: the secret file must be owner-readable only (mode 0600).";
  }
  if (message.includes("SECRET_ENV_MISSING")) {
    return "SECRET_ENV_MISSING: the referenced environment variable is not set.";
  }
  if (message.includes("SECRET_FILE_MISSING")) {
    return "SECRET_FILE_MISSING: the referenced secret file could not be read.";
  }
  return message;
}

/** Says what went wrong in plain words and keeps the original detail. */
export function explainProviderFailure(message: string): string {
  const known = formatWizardError(message);
  if (known !== message) return known;
  const hint = /\b(?:401|403)\b/.test(message)
    ? "The provider refused the credentials. Check the API key reference."
    : /\b404\b/.test(message)
      ? "The server answered, but not like a model provider. Check the base URL, which often ends in /v1, and the model name."
      : /abort|timed? ?out/i.test(message)
        ? "The provider did not answer in time. Check that it is running and not overloaded."
        : /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(message)
          ? "Nothing answered at this address. Check that the provider is running and that the base URL is right."
          : "";
  return hint ? `${hint} (${message})` : message;
}
