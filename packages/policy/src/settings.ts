import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  ProvidersConfigSchema,
  defaultProvidersConfig,
  rejectRawProviderSecrets,
  type ProvidersConfig,
} from "./providers.js";
import { SettingsValidationError } from "./secrets.js";

/**
 * The privileged capabilities of Vanta Prime.
 * Every selector defaults to OFF (enabled: false) on a fresh install.
 */
export const CAPABILITY_KEYS = [
  "filesystem.readWorkspace",
  "filesystem.writeWorkspace",
  "filesystem.deleteWorkspace",
  "shell.localExec",
  "backends.docker",
  "backends.ssh",
  "network.outboundHttp",
  "browser.automation",
  "subagents.spawn",
  "skills.selfModify",
  "scheduler.cronWrite",
  "channels.externalSend",
  "acp.remoteTransport",
  "memory.autoPersist",
  "vcs.local",
  "vcs.remotePush",
  "media.generate",
] as const;

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export type RiskTier = "low" | "medium" | "high";
export type ApprovalMode = "ask" | "allow";
export type EffectiveMode = "deny" | "ask" | "allow";

export interface CapabilityMeta {
  readonly label: string;
  readonly description: string;
  readonly risk: RiskTier;
  /** Approval mode applied when an operator first switches the selector ON. */
  readonly defaultApproval: ApprovalMode;
}

export const CAPABILITY_META: Record<CapabilityKey, CapabilityMeta> = {
  "filesystem.readWorkspace": {
    label: "Read workspace files",
    description: "Read files strictly inside the active workspace root.",
    risk: "low",
    defaultApproval: "allow",
  },
  "filesystem.writeWorkspace": {
    label: "Write workspace files",
    description: "Create or modify files strictly inside the active workspace root.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "filesystem.deleteWorkspace": {
    label: "Delete workspace files",
    description: "Delete single regular files strictly inside the active workspace root. Never recursive.",
    risk: "high",
    defaultApproval: "ask",
  },
  "shell.localExec": {
    label: "Local shell execution",
    description: "Execute shell commands on the local backend.",
    risk: "high",
    defaultApproval: "ask",
  },
  "backends.docker": {
    label: "Docker backend",
    description: "Provision isolated Docker containers for execution and subagents.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "backends.ssh": {
    label: "SSH backend",
    description: "Run commands and transfer files on registered remote hosts.",
    risk: "high",
    defaultApproval: "ask",
  },
  "network.outboundHttp": {
    label: "Outbound HTTP(S)",
    description: "Make outbound HTTP/S requests, restricted by the domain allowlist when set.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "browser.automation": {
    label: "Browser automation",
    description:
      "Navigate and interact with allowlisted web pages in an isolated Chromium context.",
    risk: "high",
    defaultApproval: "ask",
  },
  "subagents.spawn": {
    label: "Spawn subagents",
    description: "Delegate work to isolated child agents.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "skills.selfModify": {
    label: "Skill self-modification",
    description: "Create or refine SKILL.md files on disk.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "scheduler.cronWrite": {
    label: "Cron job writes",
    description: "Create, edit, or delete scheduled jobs.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "channels.externalSend": {
    label: "External channel delivery",
    description: "Deliver messages and reports to external channels.",
    risk: "high",
    defaultApproval: "ask",
  },
  "acp.remoteTransport": {
    label: "ACP remote transport",
    description: "Expose the ACP server beyond local stdio over WebSocket/HTTP.",
    risk: "high",
    defaultApproval: "ask",
  },
  "memory.autoPersist": {
    label: "Automatic memory persistence",
    description: "Write durable notes to MEMORY.md and the notes directory.",
    risk: "low",
    defaultApproval: "allow",
  },
  "vcs.local": {
    label: "Local git worktrees",
    description:
      "Create, inspect, commit, and remove isolated run worktrees without mutating the primary checkout.",
    risk: "medium",
    defaultApproval: "ask",
  },
  "vcs.remotePush": {
    label: "Remote git push",
    description:
      "Push a run branch to a remote after a diff-first preview. Always requires explicit human approval.",
    risk: "high",
    defaultApproval: "ask",
  },
  "media.generate": {
    label: "Media generation",
    description:
      "Generate image, audio, or video artifacts through a declared media provider and persist them with provenance sidecars.",
    risk: "medium",
    defaultApproval: "ask",
  },
};

/** Capabilities that never run in allow mode; a granted selector still asks. */
export const ALWAYS_APPROVAL_CAPABILITIES: readonly CapabilityKey[] = [
  "vcs.remotePush",
];

export const CapabilityStateSchema = z.object({
  enabled: z.boolean().default(false),
  approval: z.enum(["ask", "allow"]).optional(),
});

export type CapabilityState = z.infer<typeof CapabilityStateSchema>;

export const ValidatedSourceSchema = z.object({
  id: z.string().regex(/^SRC-\d{3,}$/),
  title: z.string().min(1),
  uri: z.string().min(1),
  sha256: z.string().optional(),
  approvedBy: z.string().min(1),
  approvedAt: z.string().datetime(),
});

export type ValidatedSource = z.infer<typeof ValidatedSourceSchema>;

export const RegulatoryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  requireStrictCitations: z.boolean().default(true),
  failClosedOnNoSources: z.boolean().default(true),
  validatedSources: z.array(ValidatedSourceSchema).default([]),
});

export type RegulatoryConfig = z.infer<typeof RegulatoryConfigSchema>;

export const NetworkConfigSchema = z.object({
  allowlist: z.array(z.string().min(1)).default([]),
});

export type NetworkConfig = z.infer<typeof NetworkConfigSchema>;

export const SkillsConfigSchema = z.object({
  requireSignedIndex: z.boolean().default(true),
});

export type SkillsConfig = z.infer<typeof SkillsConfigSchema>;

/**
 * A local flag may tighten Regulatory Mode but never weaken a global floor.
 */
export function effectiveRegulatory(
  globalSettings: RegulatoryConfig,
  localFlag: boolean
): RegulatoryConfig {
  return {
    ...globalSettings,
    enabled: Boolean(globalSettings.enabled || localFlag),
  };
}

const capabilitiesShape = Object.fromEntries(
  CAPABILITY_KEYS.map((key) => [
    key,
    CapabilityStateSchema.default({
      enabled: false,
      approval: CAPABILITY_META[key].defaultApproval,
    }),
  ])
) as unknown as Record<CapabilityKey, typeof CapabilityStateSchema>;

const capabilitiesObjectSchema = z.object(capabilitiesShape);

/**
 * Accepts a partial or empty capabilities object and fills every selector
 * with its default-OFF, risk-tiered approval state.
 */
export const CapabilitiesSchema = z.preprocess((value) => {
  const input =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = {};
  for (const key of CAPABILITY_KEYS) {
    const given =
      input[key] && typeof input[key] === "object" && !Array.isArray(input[key])
        ? (input[key] as Record<string, unknown>)
        : {};
    merged[key] = {
      enabled: false,
      approval: CAPABILITY_META[key].defaultApproval,
      ...given,
    };
  }
  return merged;
}, capabilitiesObjectSchema);

/**
 * Control files owned by the VCS service. These stay blocked for every tool,
 * regardless of the configured blockedPathPatterns.
 */
export const WORKTREE_CONTROL_PATH_PATTERNS: readonly string[] = [
  ".vanta/worktrees.json",
  ".vanta/worktrees.json.*",
];

function foldPathSegment(segment: string): string {
  return segment
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .replace(/:.*$/s, "")
    .replace(/[. ]+$/, "");
}

/**
 * True when a path names a worktree control file, including case and
 * filesystem aliases of it.
 */
export function isWorktreeControlPath(target: string): boolean {
  const segments = target
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .map(foldPathSegment);
  for (let i = 0; i + 1 < segments.length; i++) {
    if (segments[i] !== ".vanta") continue;
    const name = segments[i + 1]!;
    if (name === "worktrees.json" || name.startsWith("worktrees.json.")) return true;
  }
  return false;
}

export const DEFAULT_BLOCKED_PATH_PATTERNS = [
  ".gateway-token",
  ".gateway-token.*",
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_rsa*",
  "id_ed25519*",
  ".ssh/*",
  ".aws/credentials",
  ".config/gcloud/*",
  "snapshots",
  "snapshots/**",
  "evidence",
  "evidence/**",
  ".vanta/artifacts",
  ".vanta/artifacts/**",
  ...WORKTREE_CONTROL_PATH_PATTERNS,
  "vanta.db",
  "vanta.db-wal",
  "vanta.db-shm",
  "vanta.db.anchor.json",
  "vanta.db.checkpoint.json",
  "verify/skills-provenance.json",
];

export const VantaSecuritySettingsSchema = z.object({
  workspaceRoot: z.string().min(1),
  capabilities: CapabilitiesSchema.default({}),
  regulatory: RegulatoryConfigSchema.default({}),
  skills: SkillsConfigSchema.default({}),
  network: NetworkConfigSchema.default({}),
  blockedPathPatterns: z
    .array(z.string().min(1))
    .default(DEFAULT_BLOCKED_PATH_PATTERNS),
  providers: z.preprocess(
    (value) => (value === undefined ? defaultProvidersConfig() : value),
    ProvidersConfigSchema
  ),
});

export type VantaSecuritySettings = z.infer<typeof VantaSecuritySettingsSchema>;
export type VantaSettings = VantaSecuritySettings;
export const SettingsSchema = VantaSecuritySettingsSchema;

export function defaultCapabilityStates(): Record<
  CapabilityKey,
  { enabled: boolean; approval: ApprovalMode }
> {
  return Object.fromEntries(
    CAPABILITY_KEYS.map((key) => [
      key,
      { enabled: false, approval: CAPABILITY_META[key].defaultApproval },
    ])
  ) as Record<CapabilityKey, { enabled: boolean; approval: ApprovalMode }>;
}

export function loadDefaultSettings(
  workspaceRoot: string
): VantaSecuritySettings {
  return VantaSecuritySettingsSchema.parse({ workspaceRoot });
}

/**
 * Validates and normalizes an untrusted settings object against the schema.
 * Fills any omitted capability with its default-OFF state.
 */
export function parseSettings(
  input: unknown,
  workspaceRoot: string
): VantaSecuritySettings {
  const withRoot =
    input && typeof input === "object"
      ? { ...(input as Record<string, unknown>), workspaceRoot }
      : { workspaceRoot };
  rejectRawProviderSecrets(withRoot);
  let parsed: VantaSecuritySettings;
  try {
    parsed = VantaSecuritySettingsSchema.parse(withRoot);
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      const secretIssue = err.issues.find((issue) =>
        issue.message.includes("SECRET_REF_REQUIRED")
      );
      if (secretIssue) {
        throw new SettingsValidationError(
          "SECRET_REF_REQUIRED",
          secretIssue.message
        );
      }
    }
    throw err;
  }
  for (const key of CAPABILITY_KEYS) {
    const state = parsed.capabilities[key];
    if (state.approval === undefined) {
      state.approval = CAPABILITY_META[key].defaultApproval;
    }
    if (ALWAYS_APPROVAL_CAPABILITIES.includes(key)) {
      state.approval = "ask";
    }
  }
  parsed.blockedPathPatterns = [
    ...new Set([...DEFAULT_BLOCKED_PATH_PATTERNS, ...parsed.blockedPathPatterns]),
  ];
  return parsed;
}

/**
 * Effective mode: a disabled selector is always "deny", regardless of the
 * stored approval preference.
 */
export function effectiveMode(
  settings: VantaSecuritySettings,
  key: CapabilityKey
): EffectiveMode {
  const state = settings.capabilities[key];
  if (!state?.enabled) return "deny";
  return state.approval ?? CAPABILITY_META[key].defaultApproval;
}

export function intersectApprovalModes(...modes: EffectiveMode[]): EffectiveMode {
  if (modes.includes("deny")) return "deny";
  return modes.includes("ask") ? "ask" : "allow";
}

export function enabledCapabilityCount(
  settings: VantaSecuritySettings
): number {
  return CAPABILITY_KEYS.filter((key) => settings.capabilities[key].enabled)
    .length;
}

/**
 * Deep-merge an operator patch into existing settings, then re-validate.
 * Unknown top-level keys are rejected by the schema parser.
 */
export function applySettingsPatch(
  current: VantaSecuritySettings,
  patch: {
    capabilities?: Partial<
      Record<CapabilityKey, { enabled?: boolean; approval?: ApprovalMode }>
    >;
    regulatory?: Partial<RegulatoryConfig>;
    skills?: Partial<SkillsConfig>;
    network?: Partial<NetworkConfig>;
    blockedPathPatterns?: string[];
    providers?: Partial<ProvidersConfig> & {
      entries?: ProvidersConfig["entries"];
    };
  },
  workspaceRoot: string
): VantaSecuritySettings {
  const nextCapabilities: Record<string, unknown> = {};
  for (const key of CAPABILITY_KEYS) {
    nextCapabilities[key] = {
      ...current.capabilities[key],
      ...(patch.capabilities?.[key] ?? {}),
    };
  }

  const next = {
    workspaceRoot,
    capabilities: nextCapabilities,
    regulatory: { ...current.regulatory, ...(patch.regulatory ?? {}) },
    skills: { ...current.skills, ...(patch.skills ?? {}) },
    network: { ...current.network, ...(patch.network ?? {}) },
    blockedPathPatterns:
      patch.blockedPathPatterns ?? current.blockedPathPatterns,
    providers: patch.providers
      ? {
          activeId: patch.providers.activeId ?? current.providers.activeId,
          entries: patch.providers.entries ?? current.providers.entries,
          fallbackChains:
            patch.providers.fallbackChains ??
            (patch.providers.entries || patch.providers.activeId
              ? undefined
              : current.providers.fallbackChains),
          multimodal: patch.providers.multimodal ?? current.providers.multimodal,
        }
      : current.providers,
  };

  return parseSettings(next, workspaceRoot);
}

/**
 * Persists settings to <workspaceRoot>/settings.json with owner-only mode.
 * Pass `filePath` to store settings outside the workspace (for example
 * `<home>/settings.json` when the CLI owns the home layout).
 */
export class SettingsStore {
  private readonly filePath: string;

  constructor(
    private readonly workspaceRoot: string,
    filePath?: string
  ) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.filePath = filePath
      ? path.resolve(filePath)
      : path.join(this.workspaceRoot, "settings.json");
  }

  get path(): string {
    return this.filePath;
  }

  loadSync(): VantaSecuritySettings {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      return parseSettings(JSON.parse(raw), this.workspaceRoot);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return loadDefaultSettings(this.workspaceRoot);
      throw err;
    }
  }

  saveSync(settings: VantaSecuritySettings): void {
    fs.mkdirSync(this.workspaceRoot, { recursive: true });
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const payload = JSON.stringify(
      { ...settings, workspaceRoot: this.workspaceRoot },
      null,
      2
    );
    fs.writeFileSync(this.filePath, `${payload}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // best-effort on filesystems without POSIX permissions
    }
  }
}
