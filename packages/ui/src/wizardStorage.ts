export const WIZARD_DISMISSED_KEY = "vanta.wizardDismissed";

export function isWizardDismissed(): boolean {
  try {
    return (
      window.localStorage.getItem(WIZARD_DISMISSED_KEY) === "1" ||
      window.sessionStorage.getItem(WIZARD_DISMISSED_KEY) === "1"
    );
  } catch {
    return false;
  }
}

export function markWizardDismissed(): void {
  try {
    window.localStorage.setItem(WIZARD_DISMISSED_KEY, "1");
    window.sessionStorage.setItem(WIZARD_DISMISSED_KEY, "1");
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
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
