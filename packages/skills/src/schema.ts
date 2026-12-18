import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

export const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const SkillFrontmatterSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(SKILL_NAME_REGEX, "Must be lowercase alphanumeric with hyphens"),
  description: z.string().min(1).max(1024),
  compatibility: z.string().max(512).optional(),
  "allowed-tools": z.string().optional(),
  metadata: z.record(z.string()).optional(),
});

export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

export interface SkillSummary {
  name: string;
  description: string;
  compatibility?: string;
  allowedTools: string[];
  dirPath: string;
}

export interface LoadedSkill extends SkillSummary {
  body: string;
  raw: string;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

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
