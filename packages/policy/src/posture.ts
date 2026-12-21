import {
  DEFAULT_PROVIDER_BASE_URL,
  DEFAULT_PROVIDER_ID,
  DEFAULT_PROVIDER_MODEL,
  type ProvidersConfig,
} from "./providers.js";
import {
  CAPABILITY_KEYS,
  CAPABILITY_META,
  applySettingsPatch,
  defaultCapabilityStates,
  type ApprovalMode,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "./settings.js";

export const POSTURE_PRESET_IDS = [
  "locked-down",
  "observer",
  "workspace-assistant",
  "regulatory-analyst",
] as const;

export type PosturePresetId = (typeof POSTURE_PRESET_IDS)[number];

export const HIGH_RISK_CAPABILITY_KEYS: readonly CapabilityKey[] =
  CAPABILITY_KEYS.filter((key) => CAPABILITY_META[key].risk === "high");

export interface PostureCapabilityState {
  enabled: boolean;
  approval: ApprovalMode;
}

export interface PosturePreset {
  id: PosturePresetId;
  label: string;
  summary: string;
  regulatoryEnabled: boolean;
  capabilities: Record<CapabilityKey, PostureCapabilityState>;
}

export interface PosturePresetPatch {
  capabilities: Record<CapabilityKey, PostureCapabilityState>;
  regulatory: { enabled: boolean };
}

function cloneDefaults(): Record<CapabilityKey, PostureCapabilityState> {
  return defaultCapabilityStates();
}

function enableAsk(
  capabilities: Record<CapabilityKey, PostureCapabilityState>,
  keys: readonly CapabilityKey[]
): Record<CapabilityKey, PostureCapabilityState> {
  const next = { ...capabilities };
  for (const key of keys) {
    next[key] = { enabled: true, approval: "ask" };
  }
  return next;
}

function preset(
  id: PosturePresetId,
  label: string,
  summary: string,
  enabled: readonly CapabilityKey[],
  regulatoryEnabled: boolean
): PosturePreset {
  return {
    id,
    label,
    summary,
    regulatoryEnabled,
    capabilities: enableAsk(cloneDefaults(), enabled),
  };
}

/**
 * Named operator postures. Every enabled selector stays in `ask` mode.
 * High-risk capabilities remain OFF in every preset.
 */
export const POSTURE_PRESETS: readonly PosturePreset[] = [
  preset(
    "locked-down",
    "Locked down",
    "Keep every capability off and Regulatory Mode off. This matches a fresh install.",
    [],
    false
  ),
  preset(
    "observer",
    "Observer",
    "Allow workspace reads after operator approval. Every other capability stays off.",
    ["filesystem.readWorkspace"],
    false
  ),
  preset(
    "workspace-assistant",
    "Workspace assistant",
    "Allow workspace reads, workspace writes, and durable memory notes, each after operator approval.",
    [
      "filesystem.readWorkspace",
      "filesystem.writeWorkspace",
      "memory.autoPersist",
    ],
    false
  ),
  preset(
    "regulatory-analyst",
    "Regulatory analyst",
    "Allow workspace reads after operator approval and turn Regulatory Mode on so answers must cite validated sources.",
    ["filesystem.readWorkspace"],
    true
  ),
];

const PRESET_BY_ID: Record<PosturePresetId, PosturePreset> = Object.fromEntries(
  POSTURE_PRESETS.map((item) => [item.id, item])
) as Record<PosturePresetId, PosturePreset>;

export function isPosturePresetId(value: unknown): value is PosturePresetId {
  return (
    typeof value === "string" &&
    (POSTURE_PRESET_IDS as readonly string[]).includes(value)
  );
}

export function getPosturePreset(id: PosturePresetId): PosturePreset {
  return PRESET_BY_ID[id];
}

export function listPosturePresets(): PosturePreset[] {
  return POSTURE_PRESETS.map((item) => ({
    ...item,
    capabilities: { ...item.capabilities },
  }));
}

export function enabledCapabilityKeys(
  presetValue: PosturePreset
): CapabilityKey[] {
  return CAPABILITY_KEYS.filter((key) => presetValue.capabilities[key].enabled);
}

export function posturePresetPatch(id: PosturePresetId): PosturePresetPatch {
  const selected = getPosturePreset(id);
  return {
    capabilities: { ...selected.capabilities },
    regulatory: { enabled: selected.regulatoryEnabled },
  };
}

export function applyPosturePreset(
  current: VantaSecuritySettings,
  id: PosturePresetId,
  workspaceRoot: string
): VantaSecuritySettings {
  return applySettingsPatch(current, posturePresetPatch(id), workspaceRoot);
}

export function hasConfiguredProvider(
  providers: Partial<ProvidersConfig> | null | undefined
): boolean {
  if (!providers) return false;
  if (typeof providers.activeId !== "string" || providers.activeId.trim() === "") {
    return false;
  }
  return Array.isArray(providers.entries) && providers.entries.length > 0;
}

/**
 * Fresh installs materialize a placeholder local provider. Treat that
 * unconfirmed default as "not yet configured" for first-run onboarding.
 */
export function isPlaceholderProviderConfig(
  providers: Partial<ProvidersConfig> | null | undefined
): boolean {
  if (!hasConfiguredProvider(providers) || !providers?.entries) return true;
  if (providers.entries.length !== 1) return false;
  const entry = providers.entries[0];
  if (!entry) return true;
  return (
    providers.activeId === DEFAULT_PROVIDER_ID &&
    entry.id === DEFAULT_PROVIDER_ID &&
    (entry.kind ?? "openai-compatible") === "openai-compatible" &&
    (entry.baseUrl ?? "") === DEFAULT_PROVIDER_BASE_URL &&
    entry.model === DEFAULT_PROVIDER_MODEL &&
    (entry.apiKeyRef === undefined ||
      entry.apiKeyRef === "" ||
      entry.apiKeyRef === "none")
  );
}

export function needsProviderOnboarding(
  providers: Partial<ProvidersConfig> | null | undefined
): boolean {
  return !hasConfiguredProvider(providers) || isPlaceholderProviderConfig(providers);
}
