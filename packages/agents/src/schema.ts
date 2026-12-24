import { z } from "zod";
import {
  CAPABILITY_KEYS,
  CAPABILITY_META,
  PROVIDER_ROLES,
  type ApprovalMode,
  type CapabilityKey,
  type ProviderRole,
} from "@vanta-prime/policy";
import { AGENT_PROFILE_INVALID, AGENT_ROUTE_INVALID, AgentError } from "./errors.js";

export const AGENT_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const SKILL_ID_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ROUTE_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface AgentCapabilityGrant {
  enabled: boolean;
  approval: ApprovalMode;
}

export type AgentCapabilityPolicy = Record<CapabilityKey, AgentCapabilityGrant>;

export interface AgentModelOverride {
  role?: ProviderRole;
  providerId?: string;
  modelId?: string;
}

export interface AgentMessagingPolicy {
  allowSendTo?: string[];
  allowReceiveFrom?: string[];
  maxHopDepth?: number;
  allowedRelayCapabilities?: CapabilityKey[];
}

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  model?: AgentModelOverride;
  skills: string[];
  capabilities: AgentCapabilityPolicy;
  messaging?: AgentMessagingPolicy;
  workspaceRoot: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentProfileInput {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  model?: AgentModelOverride;
  skills?: string[];
  capabilities?: Partial<Record<CapabilityKey, Partial<AgentCapabilityGrant>>>;
  messaging?: AgentMessagingPolicy;
  workspaceRoot?: string;
  enabled?: boolean;
}

export interface AgentProfilePatch {
  name?: string;
  description?: string;
  systemPrompt?: string;
  model?: AgentModelOverride | null;
  skills?: string[];
  capabilities?: Partial<Record<CapabilityKey, Partial<AgentCapabilityGrant>>>;
  messaging?: AgentMessagingPolicy | null;
  workspaceRoot?: string;
  enabled?: boolean;
}

export interface RoutingMatch {
  origin?: string;
  channelId?: string;
  topic?: string;
  pattern?: string;
  intent?: string;
  default?: boolean;
}

export interface RoutingRule {
  id: string;
  priority: number;
  match: RoutingMatch;
  targetAgentId: string;
  enabled: boolean;
}

export interface RoutingEnvelope {
  origin?: string;
  channelId?: string;
  topic?: string;
  pattern?: string;
  intent?: string;
  text?: string;
}

export interface RoutingDecision {
  immutable: true;
  ruleId: string;
  targetAgentId: string;
  envelope: RoutingEnvelope;
  resolvedAt: string;
}

export interface RoutingResolution {
  profile: AgentProfile;
  ruleId: string;
  decision: RoutingDecision;
}

export const AgentIdSchema = z
  .string()
  .regex(AGENT_ID_REGEX, "Agent id must be a safe slug.");

const SkillIdSchema = z
  .string()
  .regex(SKILL_ID_REGEX, "Skill id must be lowercase alphanumeric with hyphens.");

const CapabilityGrantSchema = z.object({
  enabled: z.boolean().default(false),
  approval: z.enum(["ask", "allow"]).optional(),
});

const ModelOverrideSchema = z
  .object({
    role: z.enum(PROVIDER_ROLES).optional(),
    providerId: z.string().min(1).max(128).optional(),
    modelId: z.string().min(1).max(256).optional(),
  })
  .strict();

export function defaultAgentCapabilities(): AgentCapabilityPolicy {
  return Object.fromEntries(
    CAPABILITY_KEYS.map((key) => [
      key,
      { enabled: false, approval: CAPABILITY_META[key].defaultApproval },
    ])
  ) as AgentCapabilityPolicy;
}

export function normalizeAgentCapabilities(
  input: unknown
): AgentCapabilityPolicy {
  const source =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const next = defaultAgentCapabilities();
  for (const key of CAPABILITY_KEYS) {
    const given = source[key];
    if (given === undefined) continue;
    const parsed = CapabilityGrantSchema.safeParse(given);
    if (!parsed.success) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        `Invalid capability grant for '${key}'.`
      );
    }
    next[key] = {
      enabled: parsed.data.enabled,
      approval: parsed.data.approval ?? CAPABILITY_META[key].defaultApproval,
    };
  }
  for (const key of Object.keys(source)) {
    if (!(CAPABILITY_KEYS as readonly string[]).includes(key)) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        `Unknown capability '${key}'.`
      );
    }
  }
  return next;
}

function normalizeSkills(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw new AgentError(AGENT_PROFILE_INVALID, "skills must be an array.");
  }
  const skills: string[] = [];
  for (const item of input) {
    const parsed = SkillIdSchema.safeParse(item);
    if (!parsed.success) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        `Invalid skill id '${String(item)}'.`
      );
    }
    if (!skills.includes(parsed.data)) skills.push(parsed.data);
  }
  return skills;
}

export const DEFAULT_MAX_HOP_DEPTH = 3;

function normalizeAgentIdList(input: unknown, field: string): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw new AgentError(AGENT_PROFILE_INVALID, `${field} must be an array.`);
  }
  const ids: string[] = [];
  for (const item of input) {
    const parsed = AgentIdSchema.safeParse(item);
    if (!parsed.success) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        `Invalid agent id '${String(item)}' in ${field}.`
      );
    }
    if (!ids.includes(parsed.data)) ids.push(parsed.data);
  }
  return ids;
}

export function normalizeAgentMessaging(
  input: unknown
): AgentMessagingPolicy | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new AgentError(AGENT_PROFILE_INVALID, "messaging must be an object.");
  }
  const row = input as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (
      key !== "allowSendTo" &&
      key !== "allowReceiveFrom" &&
      key !== "maxHopDepth" &&
      key !== "allowedRelayCapabilities"
    ) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        `Unknown messaging field '${key}'.`
      );
    }
  }
  const messaging: AgentMessagingPolicy = {
    allowSendTo: normalizeAgentIdList(row.allowSendTo, "allowSendTo"),
    allowReceiveFrom: normalizeAgentIdList(row.allowReceiveFrom, "allowReceiveFrom"),
  };
  if (row.maxHopDepth !== undefined) {
    if (
      typeof row.maxHopDepth !== "number" ||
      !Number.isInteger(row.maxHopDepth) ||
      row.maxHopDepth < 1
    ) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        "maxHopDepth must be an integer >= 1."
      );
    }
    messaging.maxHopDepth = row.maxHopDepth;
  }
  if (row.allowedRelayCapabilities !== undefined) {
    if (!Array.isArray(row.allowedRelayCapabilities)) {
      throw new AgentError(
        AGENT_PROFILE_INVALID,
        "allowedRelayCapabilities must be an array."
      );
    }
    const caps: CapabilityKey[] = [];
    for (const item of row.allowedRelayCapabilities) {
      if (
        typeof item !== "string" ||
        !(CAPABILITY_KEYS as readonly string[]).includes(item)
      ) {
        throw new AgentError(
          AGENT_PROFILE_INVALID,
          `Unknown relay capability '${String(item)}'.`
        );
      }
      const key = item as CapabilityKey;
      if (!caps.includes(key)) caps.push(key);
    }
    messaging.allowedRelayCapabilities = caps;
  } else {
    messaging.allowedRelayCapabilities = [];
  }
  return messaging;
}

function normalizeModel(input: unknown): AgentModelOverride | undefined {
  if (input === undefined || input === null) return undefined;
  const parsed = ModelOverrideSchema.safeParse(input);
  if (!parsed.success) {
    throw new AgentError(AGENT_PROFILE_INVALID, "Invalid model override.");
  }
  if (!parsed.data.role && !parsed.data.providerId && !parsed.data.modelId) {
    return undefined;
  }
  return parsed.data;
}

export function parseAgentProfileInput(input: unknown): AgentProfileInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AgentError(AGENT_PROFILE_INVALID, "Agent profile must be an object.");
  }
  const row = input as Record<string, unknown>;
  const id = AgentIdSchema.safeParse(typeof row.id === "string" ? row.id.trim() : row.id);
  if (!id.success) {
    throw new AgentError(
      AGENT_PROFILE_INVALID,
      `Agent id '${String(row.id ?? "")}' is invalid.`
    );
  }
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const description = typeof row.description === "string" ? row.description.trim() : "";
  const systemPrompt =
    typeof row.systemPrompt === "string" ? row.systemPrompt : "";
  if (!name || name.length > 128) {
    throw new AgentError(AGENT_PROFILE_INVALID, "Agent name is required.");
  }
  if (!description || description.length > 1024) {
    throw new AgentError(AGENT_PROFILE_INVALID, "Agent description is required.");
  }
  if (!systemPrompt.trim() || systemPrompt.length > 32_000) {
    throw new AgentError(AGENT_PROFILE_INVALID, "Agent systemPrompt is required.");
  }
  const workspaceRoot =
    typeof row.workspaceRoot === "string" && row.workspaceRoot.trim().length > 0
      ? row.workspaceRoot.trim()
      : undefined;
  return {
    id: id.data,
    name,
    description,
    systemPrompt,
    model: normalizeModel(row.model),
    skills: normalizeSkills(row.skills),
    capabilities: normalizeAgentCapabilities(row.capabilities),
    messaging: normalizeAgentMessaging(row.messaging),
    workspaceRoot,
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
  };
}

export function parseAgentProfilePatch(input: unknown): AgentProfilePatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AgentError(AGENT_PROFILE_INVALID, "Agent profile patch must be an object.");
  }
  const row = input as Record<string, unknown>;
  const patch: AgentProfilePatch = {};
  if (row.name !== undefined) {
    if (typeof row.name !== "string" || !row.name.trim() || row.name.trim().length > 128) {
      throw new AgentError(AGENT_PROFILE_INVALID, "Agent name is invalid.");
    }
    patch.name = row.name.trim();
  }
  if (row.description !== undefined) {
    if (
      typeof row.description !== "string" ||
      !row.description.trim() ||
      row.description.trim().length > 1024
    ) {
      throw new AgentError(AGENT_PROFILE_INVALID, "Agent description is invalid.");
    }
    patch.description = row.description.trim();
  }
  if (row.systemPrompt !== undefined) {
    if (
      typeof row.systemPrompt !== "string" ||
      !row.systemPrompt.trim() ||
      row.systemPrompt.length > 32_000
    ) {
      throw new AgentError(AGENT_PROFILE_INVALID, "Agent systemPrompt is invalid.");
    }
    patch.systemPrompt = row.systemPrompt;
  }
  if (row.model !== undefined) {
    patch.model = row.model === null ? null : normalizeModel(row.model) ?? null;
  }
  if (row.skills !== undefined) patch.skills = normalizeSkills(row.skills);
  if (row.capabilities !== undefined) {
    patch.capabilities = normalizeAgentCapabilities(row.capabilities);
  }
  if (row.messaging !== undefined) {
    patch.messaging =
      row.messaging === null ? null : normalizeAgentMessaging(row.messaging) ?? null;
  }
  if (row.workspaceRoot !== undefined) {
    if (typeof row.workspaceRoot !== "string" || !row.workspaceRoot.trim()) {
      throw new AgentError(AGENT_PROFILE_INVALID, "workspaceRoot is invalid.");
    }
    patch.workspaceRoot = row.workspaceRoot.trim();
  }
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") {
      throw new AgentError(AGENT_PROFILE_INVALID, "enabled must be a boolean.");
    }
    patch.enabled = row.enabled;
  }
  return patch;
}

const RoutingMatchSchema = z
  .object({
    origin: z.string().min(1).max(160).optional(),
    channelId: z.string().min(1).max(128).optional(),
    topic: z.string().min(1).max(256).optional(),
    pattern: z.string().min(1).max(256).optional(),
    intent: z.string().min(1).max(128).optional(),
    default: z.boolean().optional(),
  })
  .strict();

export function parseRoutingRule(input: unknown): RoutingRule {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AgentError(AGENT_ROUTE_INVALID, "Routing rule must be an object.");
  }
  const row = input as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (!ROUTE_ID_REGEX.test(id)) {
    throw new AgentError(AGENT_ROUTE_INVALID, `Routing rule id '${String(row.id ?? "")}' is invalid.`);
  }
  const priority = row.priority;
  if (typeof priority !== "number" || !Number.isInteger(priority)) {
    throw new AgentError(AGENT_ROUTE_INVALID, `Routing rule '${id}' needs an integer priority.`);
  }
  const targetAgentId =
    typeof row.targetAgentId === "string" ? row.targetAgentId.trim() : "";
  if (!AGENT_ID_REGEX.test(targetAgentId)) {
    throw new AgentError(
      AGENT_ROUTE_INVALID,
      `Routing rule '${id}' has an invalid targetAgentId.`
    );
  }
  const matchParsed = RoutingMatchSchema.safeParse(row.match ?? {});
  if (!matchParsed.success) {
    throw new AgentError(AGENT_ROUTE_INVALID, `Routing rule '${id}' has an invalid match.`);
  }
  const match = matchParsed.data;
  const hasCriterion = Boolean(
    match.origin ||
      match.channelId ||
      match.topic ||
      match.pattern ||
      match.intent ||
      match.default
  );
  if (!hasCriterion) {
    throw new AgentError(
      AGENT_ROUTE_INVALID,
      `Routing rule '${id}' must declare a match criterion or default.`
    );
  }
  return {
    id,
    priority,
    match,
    targetAgentId,
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
  };
}

export function parseRoutingEnvelope(input: unknown): RoutingEnvelope {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new AgentError(AGENT_ROUTE_INVALID, "Routing envelope must be an object.");
  }
  const row = input as Record<string, unknown>;
  const envelope: RoutingEnvelope = {};
  for (const key of ["origin", "channelId", "topic", "pattern", "intent", "text"] as const) {
    const value = row[key];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      throw new AgentError(AGENT_ROUTE_INVALID, `Envelope field '${key}' must be a string.`);
    }
    envelope[key] = value;
  }
  return envelope;
}
