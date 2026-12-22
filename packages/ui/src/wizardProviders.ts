/** Stored provider entry. Fields the wizard does not edit are carried through untouched. */
export interface StoredProviderEntry {
  id: string;
  label: string;
  kind: string;
  baseUrl: string;
  model: string;
  apiKeyRef?: string;
  secretRef?: string;
  roles?: string[];
  declaredHosts?: string[];
  [extra: string]: unknown;
}

export interface StoredProviders {
  activeId?: string;
  entries?: StoredProviderEntry[];
  fallbackChains?: Record<string, string[] | undefined>;
}

export interface EditedProvider {
  id: string;
  label: string;
  kind: string;
  baseUrl: string;
  model: string;
  apiKeyRef: string;
}

export interface ProviderUpdate {
  activeId: string;
  entries: StoredProviderEntry[];
  fallbackChains?: Record<string, string[] | undefined>;
}

function hostOf(baseUrl: string): string | undefined {
  try {
    return new URL(baseUrl).hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** If the edit moves the provider to a new host, that host replaces the old one. */
function updatedHosts(
  previous: StoredProviderEntry | undefined,
  edited: EditedProvider
): string[] | undefined {
  const hosts = previous?.declaredHosts;
  const host = hostOf(edited.baseUrl);
  if (!previous || !hosts || hosts.length === 0 || !host || hosts.includes(host)) return hosts;
  const oldHost = hostOf(previous.baseUrl);
  return [...hosts.filter((item) => item !== oldHost), host];
}

/**
 * Builds a settings.update payload that changes one provider. settings.update
 * replaces the whole entry list and resets omitted fallback chains, so both
 * must be sent in full.
 */
export function buildProviderUpdate(
  stored: StoredProviders | undefined,
  edited: EditedProvider
): ProviderUpdate {
  const existing = stored?.entries ?? [];
  const previous = existing.find((item) => item.id === edited.id);
  const declaredHosts = updatedHosts(previous, edited);
  const entry: StoredProviderEntry = {
    ...previous,
    ...edited,
    // The gateway requires the two reference fields to match.
    secretRef: edited.apiKeyRef,
    ...(declaredHosts ? { declaredHosts } : {}),
  };
  const entries = previous
    ? existing.map((item) => (item.id === edited.id ? entry : item))
    : [...existing, entry];

  // A provider without the chat role cannot take over as the active chat model.
  const servesChat = !entry.roles || entry.roles.includes("chat");
  const activeId = servesChat ? entry.id : (stored?.activeId ?? entry.id);

  const chains = stored?.fallbackChains;
  if (!chains) return { activeId, entries };
  const chat = chains.chat ?? [];
  return {
    activeId,
    entries,
    fallbackChains:
      activeId === stored?.activeId
        ? chains
        : { ...chains, chat: [activeId, ...chat.filter((id) => id !== activeId)] },
  };
}
