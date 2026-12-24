import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

/** Frozen SKILL.md / provenance schema version for the 1.0 contract. */
export const SKILL_SCHEMA_VERSION = "1.0";
/**
 * Forward-compat policy: 1.x readers accept schemaVersion "1.0" or omitted
 * (treated as 1.0). Later 1.x schema versions may add optional fields.
 * Unknown future versions such as "1.1" or "2.0" fail closed with
 * SKILL_SCHEMA_UNSUPPORTED until a matching reader ships.
 */
export const SKILL_SCHEMA_UNSUPPORTED = "SKILL_SCHEMA_UNSUPPORTED";

export const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const BLOCKED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type SkillMetadataValue =
  | string
  | number
  | boolean
  | SkillMetadataValue[]
  | { [key: string]: SkillMetadataValue };

const SkillMetadataValueSchema: z.ZodType<SkillMetadataValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(SkillMetadataValueSchema),
    z.record(SkillMetadataValueSchema),
  ])
);

export const VantaSkillMetadataSchema = z
  .object({
    requestedCapabilities: z.array(z.string()).optional(),
    agentScope: z.union([z.string(), z.array(z.string())]).optional(),
    regulatory: z.string().optional(),
  })
  .passthrough();

export type VantaSkillMetadata = z.infer<typeof VantaSkillMetadataSchema>;

export const SkillFrontmatterSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(SKILL_NAME_REGEX, "Must be lowercase alphanumeric with hyphens"),
    description: z.string().min(1).max(1024),
    compatibility: z.string().max(512).optional(),
    "allowed-tools": z.union([z.string(), z.array(z.string())]).optional(),
    metadata: z.record(SkillMetadataValueSchema).optional(),
    schemaVersion: z
      .union([
        z.literal(SKILL_SCHEMA_VERSION),
        z.literal(1),
        z.string().min(1),
        z.number(),
      ])
      .optional(),
  })
  .passthrough();

export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

export const SKILL_LAYERS = ["bundled", "user", "workspace", "agent"] as const;
export type SkillLayer = (typeof SKILL_LAYERS)[number];

export interface ShadowedSkill {
  layer: SkillLayer;
  path: string;
  description: string;
}

export interface InvalidSkill {
  name: string;
  layer: SkillLayer;
  path: string;
  errors: string[];
}

export interface SkillRootInfo {
  layer: SkillLayer;
  path: string;
  present: boolean;
}

export interface SkillSummary {
  name: string;
  description: string;
  compatibility?: string;
  allowedTools: string[];
  metadata?: Record<string, SkillMetadataValue>;
  vanta?: VantaSkillMetadata;
  dirPath: string;
  layer: SkillLayer;
  rootDir: string;
  shadowed: ShadowedSkill[];
}

export interface SkillDiscoverySnapshot {
  skills: SkillSummary[];
  invalidSkills: InvalidSkill[];
  roots: SkillRootInfo[];
}

export interface LoadedSkill extends SkillSummary {
  body: string;
  raw: string;
}

export interface SkillView {
  name: string;
  description: string;
  layer: SkillLayer;
  path: string;
  raw: string;
  body: string;
  allowedTools: string[];
  metadata?: Record<string, SkillMetadataValue>;
  vanta?: VantaSkillMetadata;
  shadowed: ShadowedSkill[];
  resources: string[];
  invalid: boolean;
  errors: string[];
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * Normalize `allowed-tools` from a space-separated string or a YAML list into
 * a de-duplicated list of tool names. Empty or missing values yield `[]`.
 */
export function normalizeAllowedTools(value: unknown): string[] {
  const raw: string[] = [];
  if (typeof value === "string") {
    raw.push(...value.split(/[\s,]+/));
  } else if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === "string") raw.push(...entry.split(/[\s,]+/));
    }
  }

  const seen = new Set<string>();
  const tools: string[] = [];
  for (const item of raw) {
    const name = item.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    tools.push(name);
  }
  return tools;
}

export function extractVantaMetadata(
  metadata: Record<string, SkillMetadataValue> | undefined
): VantaSkillMetadata | undefined {
  if (!metadata) return undefined;
  const raw = metadata.vanta;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;

  const parsed = VantaSkillMetadataSchema.safeParse(raw);
  if (!parsed.success) return undefined;

  const vanta: VantaSkillMetadata = { ...parsed.data };
  if (typeof raw.requestedCapabilities === "string") {
    vanta.requestedCapabilities = normalizeAllowedTools(raw.requestedCapabilities);
  } else if (Array.isArray(parsed.data.requestedCapabilities)) {
    vanta.requestedCapabilities = parsed.data.requestedCapabilities
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return vanta;
}

export function parseSkillMarkdown(raw: string): {
  frontmatter: SkillFrontmatter;
  body: string;
} {
  const match = raw.match(FRONTMATTER_REGEX);
  if (!match) {
    throw new Error("Invalid SKILL.md: missing YAML frontmatter delimited by ---");
  }

  const parsedYaml: unknown = parseSkillYaml(match[1]);
  if (parsedYaml && typeof parsedYaml === "object" && !Array.isArray(parsedYaml)) {
    const version = (parsedYaml as { schemaVersion?: unknown }).schemaVersion;
    if (
      version !== undefined &&
      version !== SKILL_SCHEMA_VERSION &&
      version !== 1
    ) {
      throw new Error(
        `${SKILL_SCHEMA_UNSUPPORTED}: schemaVersion '${String(version)}' is not supported by the 1.0 reader.`
      );
    }
  }
  const frontmatter = SkillFrontmatterSchema.parse(parsedYaml);
  const body = match[2].trim();

  if (!body) {
    throw new Error("Invalid SKILL.md: skill body cannot be empty");
  }

  return { frontmatter, body };
}

export function serializeSkillMarkdown(
  frontmatter: SkillFrontmatter,
  body: string
): string {
  const validated = SkillFrontmatterSchema.parse(frontmatter);
  if (!body.trim()) {
    throw new Error("Invalid SKILL.md: skill body cannot be empty");
  }
  const yamlBlock = stringifyYaml(validated).trim();
  return `---\n${yamlBlock}\n---\n\n${body.trim()}\n`;
}

export function validateSkillContent(raw: string): string[] {
  try {
    parseSkillMarkdown(raw);
    return [];
  } catch (err: unknown) {
    return [err instanceof Error ? err.message : "Invalid skill content"];
  }
}

export function parseSkillYaml(source: string): unknown {
  const parsed: unknown = parseYaml(source);
  assertNoPrototypeKeys(parsed);
  return parsed;
}

export function assertNoPrototypeKeys(value: unknown, depth = 0): void {
  if (depth > 8 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoPrototypeKeys(item, depth + 1);
    return;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (BLOCKED_OBJECT_KEYS.has(key)) {
      throw new Error(`Invalid SKILL.md: forbidden key '${key}'.`);
    }
    assertNoPrototypeKeys((value as Record<string, unknown>)[key], depth + 1);
  }
}

export const SkillProvenanceSidecarSchema = z
  .object({
    importedAt: z.string().min(1),
    sourcePath: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    declaredCapabilities: z.array(z.string()),
    importerVersion: z.string().min(1),
    schemaVersion: z
      .union([z.literal(SKILL_SCHEMA_VERSION), z.literal(1), z.string().min(1), z.number()])
      .optional(),
  })
  .passthrough();

export type SkillProvenanceSidecarV1 = z.infer<typeof SkillProvenanceSidecarSchema>;

export function parseSkillProvenanceSidecar(raw: unknown): SkillProvenanceSidecarV1 {
  assertNoPrototypeKeys(raw);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const version = (raw as { schemaVersion?: unknown }).schemaVersion;
    if (
      version !== undefined &&
      version !== SKILL_SCHEMA_VERSION &&
      version !== 1
    ) {
      throw new Error(
        `${SKILL_SCHEMA_UNSUPPORTED}: schemaVersion '${String(version)}' is not supported by the 1.0 reader.`
      );
    }
  }
  return SkillProvenanceSidecarSchema.parse(raw);
}

export interface SkillSchemaValidationSuccess {
  ok: true;
  schemaVersion: typeof SKILL_SCHEMA_VERSION;
  frontmatter: SkillFrontmatter;
  body: string;
}

export interface SkillSchemaValidationFailure {
  ok: false;
  schemaVersion: typeof SKILL_SCHEMA_VERSION;
  errors: string[];
}

export type SkillSchemaValidationResult =
  | SkillSchemaValidationSuccess
  | SkillSchemaValidationFailure;

/**
 * Validate a SKILL.md document against the frozen 1.0 schema.
 * Unknown frontmatter fields are additive and retained.
 */
export function validateSkillSchemaV1(raw: string): SkillSchemaValidationResult {
  try {
    const parsed = parseSkillMarkdown(raw);
    return {
      ok: true,
      schemaVersion: SKILL_SCHEMA_VERSION,
      frontmatter: parsed.frontmatter,
      body: parsed.body,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      schemaVersion: SKILL_SCHEMA_VERSION,
      errors: [err instanceof Error ? err.message : "Invalid skill content"],
    };
  }
}

export function isSkillLayer(value: unknown): value is SkillLayer {
  return (
    typeof value === "string" &&
    (SKILL_LAYERS as readonly string[]).includes(value)
  );
}

export function skillPermitted(
  skill: SkillSummary,
  botId: string,
  allow: (key: string) => boolean
) {
  const scope = skill.vanta?.agentScope;
  return (
    (!scope || (typeof scope === "string" ? scope === botId : scope.includes(botId))) &&
    (skill.vanta?.requestedCapabilities ?? []).every(allow)
  );
}
