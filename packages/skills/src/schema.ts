import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

export const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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

  const parsedYaml: unknown = parseYaml(match[1]);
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

export function isSkillLayer(value: unknown): value is SkillLayer {
  return (
    typeof value === "string" &&
    (SKILL_LAYERS as readonly string[]).includes(value)
  );
}
