import fs from "node:fs/promises";
import path from "node:path";
import { scrubSecrets } from "@vanta-prime/policy";
import { validateSkillResourcePath } from "./resources.js";
import {
  extractVantaMetadata,
  parseSkillMarkdown,
  VantaSkillMetadataSchema,
  type SkillFrontmatter,
  type SkillMetadataValue,
} from "./schema.js";

/** Whole-file cap for SKILL.md (64 KiB). */
export const SKILL_MD_MAX_BYTES = 64 * 1024;
/** YAML frontmatter cap (8 KiB). */
export const SKILL_FRONTMATTER_MAX_BYTES = 8 * 1024;
/** Markdown body cap (48 KiB). */
export const SKILL_BODY_MAX_BYTES = 48 * 1024;

const FRONTMATTER_BLOCK_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const MARKDOWN_LINK_REGEX = /!?\[(?:[^\]]*)\]\(([^)]+)\)/g;
const URL_SCHEME_REGEX = /^[a-z][a-z0-9+.-]*:/i;

export interface SkillValidationSuccess {
  ok: true;
  name: string;
  frontmatter: SkillFrontmatter;
  body: string;
  raw: string;
}

export interface SkillValidationFailure {
  ok: false;
  name: string;
  errors: string[];
}

export type SkillValidationResult = SkillValidationSuccess | SkillValidationFailure;

function uniqueErrors(errors: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const error of errors) {
    const trimmed = error.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function formatParseError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Invalid skill content";
}

function containsSecretPattern(text: string): boolean {
  return scrubSecrets(text) !== text;
}

function stripLinkTarget(rawTarget: string): string {
  let target = rawTarget.trim();
  if (target.startsWith("<") && target.endsWith(">")) {
    target = target.slice(1, -1).trim();
  }
  const titled = target.match(/^(\S+)\s+(?:"[^"]*"|'[^']*')$/);
  if (titled) target = titled[1]!;
  const hash = target.indexOf("#");
  if (hash >= 0) target = target.slice(0, hash);
  const query = target.indexOf("?");
  if (query >= 0) target = target.slice(0, query);
  return target.trim();
}

function isExternalOrFragmentLink(target: string): boolean {
  if (!target) return true;
  if (target.startsWith("#")) return true;
  if (target.startsWith("//")) return true;
  return URL_SCHEME_REGEX.test(target);
}

export function collectRelativeMarkdownLinks(markdown: string): string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  MARKDOWN_LINK_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_LINK_REGEX.exec(markdown)) !== null) {
    const target = stripLinkTarget(match[1] ?? "");
    if (!target || isExternalOrFragmentLink(target) || seen.has(target)) continue;
    seen.add(target);
    links.push(target);
  }
  return links;
}

function isInsideRoot(rootReal: string, targetReal: string): boolean {
  const relative = path.relative(rootReal, targetReal);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

async function validateRelativeLinks(
  skillDir: string,
  markdown: string
): Promise<string[]> {
  const errors: string[] = [];
  let skillRootReal: string;
  try {
    skillRootReal = await fs.realpath(skillDir);
  } catch {
    return ["Skill directory could not be resolved."];
  }

  for (const link of collectRelativeMarkdownLinks(markdown)) {
    const validated = validateSkillResourcePath(link);
    if (!validated.ok) {
      errors.push(
        `Relative Markdown link '${link}' is invalid: ${validated.reason}`
      );
      continue;
    }

    const candidate = path.resolve(skillRootReal, validated.path);
    if (!isInsideRoot(skillRootReal, candidate)) {
      errors.push(
        `Relative Markdown link '${link}' resolves outside the skill folder.`
      );
      continue;
    }

    try {
      const targetReal = await fs.realpath(candidate);
      if (!isInsideRoot(skillRootReal, targetReal)) {
        errors.push(
          `Relative Markdown link '${link}' resolves outside the skill folder.`
        );
        continue;
      }
      const stats = await fs.stat(targetReal);
      if (!stats.isFile() && !stats.isDirectory()) {
        errors.push(`Relative Markdown link '${link}' does not resolve to a file.`);
      }
    } catch {
      errors.push(`Broken relative Markdown link '${link}'.`);
    }
  }

  return errors;
}

function validateVantaMetadata(
  metadata: Record<string, SkillMetadataValue> | undefined
): string[] {
  if (!metadata || metadata.vanta === undefined) return [];
  const raw = metadata.vanta;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return ["metadata.vanta must be an object."];
  }
  const parsed = VantaSkillMetadataSchema.safeParse(raw);
  if (!parsed.success) {
    return parsed.error.issues.map(
      (issue) => `metadata.vanta.${issue.path.join(".") || "value"}: ${issue.message}`
    );
  }
  extractVantaMetadata(metadata);
  return [];
}

/**
 * Validate SKILL.md content without touching the filesystem.
 * Link existence is checked separately by `validateSkillDirectory`.
 */
export function validateSkillMarkdown(
  raw: string,
  folderName?: string
): SkillValidationResult {
  const errors: string[] = [];
  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes > SKILL_MD_MAX_BYTES) {
    errors.push(
      `SKILL.md exceeds the ${SKILL_MD_MAX_BYTES} byte size cap.`
    );
  }

  const match = raw.match(FRONTMATTER_BLOCK_REGEX);
  if (match) {
    const frontmatterBytes = Buffer.byteLength(match[1] ?? "", "utf8");
    if (frontmatterBytes > SKILL_FRONTMATTER_MAX_BYTES) {
      errors.push(
        `SKILL.md frontmatter exceeds the ${SKILL_FRONTMATTER_MAX_BYTES} byte size cap.`
      );
    }
    const bodyBytes = Buffer.byteLength((match[2] ?? "").trim(), "utf8");
    if (bodyBytes > SKILL_BODY_MAX_BYTES) {
      errors.push(
        `SKILL.md body exceeds the ${SKILL_BODY_MAX_BYTES} byte size cap.`
      );
    }
  }

  if (containsSecretPattern(raw)) {
    errors.push("SKILL.md contains a secret-like value.");
  }

  let parsed: { frontmatter: SkillFrontmatter; body: string } | undefined;
  try {
    parsed = parseSkillMarkdown(raw);
  } catch (err: unknown) {
    errors.push(formatParseError(err));
  }

  const name = folderName ?? parsed?.frontmatter.name ?? "unknown";
  if (parsed && folderName && parsed.frontmatter.name !== folderName) {
    errors.push(
      `Skill name '${parsed.frontmatter.name}' must match parent folder '${folderName}'.`
    );
  }
  if (parsed) {
    errors.push(
      ...validateVantaMetadata(
        parsed.frontmatter.metadata as
          | Record<string, SkillMetadataValue>
          | undefined
      )
    );
  }

  const unique = uniqueErrors(errors);
  if (unique.length > 0 || !parsed) {
    return { ok: false, name, errors: unique.length > 0 ? unique : ["Invalid skill content"] };
  }
  return {
    ok: true,
    name: parsed.frontmatter.name,
    frontmatter: parsed.frontmatter,
    body: parsed.body,
    raw,
  };
}

/**
 * Validate draft SKILL.md content for a named skill without writing to disk.
 * Uses the same schema, name-match, size, secret-scan, and relative-link
 * checks as directory validation. When the skill folder does not exist yet,
 * relative links are checked for confinement and reported as broken.
 */
export async function validateSkillDraft(
  raw: string,
  folderName: string,
  skillDir?: string
): Promise<SkillValidationResult> {
  const content = validateSkillMarkdown(raw, folderName);
  const errors = content.ok ? [] : [...content.errors];

  let resolvedDir = skillDir;
  if (!resolvedDir) {
    resolvedDir = undefined;
  } else {
    try {
      const stats = await fs.stat(resolvedDir);
      if (!stats.isDirectory()) resolvedDir = undefined;
    } catch {
      resolvedDir = undefined;
    }
  }

  if (resolvedDir) {
    errors.push(...(await validateRelativeLinks(resolvedDir, raw)));
  } else {
    errors.push(...validateDraftRelativeLinks(raw));
  }

  const unique = uniqueErrors(errors);
  if (unique.length > 0 || !content.ok) {
    return {
      ok: false,
      name: content.name,
      errors: unique.length > 0 ? unique : ["Invalid skill content"],
    };
  }
  return content;
}

function validateDraftRelativeLinks(markdown: string): string[] {
  const errors: string[] = [];
  for (const link of collectRelativeMarkdownLinks(markdown)) {
    const validated = validateSkillResourcePath(link);
    if (!validated.ok) {
      errors.push(
        `Relative Markdown link '${link}' is invalid: ${validated.reason}`
      );
      continue;
    }
    errors.push(`Broken relative Markdown link '${link}'.`);
  }
  return errors;
}

export async function validateSkillDirectory(
  skillDir: string
): Promise<SkillValidationResult> {
  const folderName = path.basename(skillDir);
  const skillFile = path.join(skillDir, "SKILL.md");

  let stats;
  try {
    stats = await fs.stat(skillFile);
  } catch {
    return {
      ok: false,
      name: folderName,
      errors: ["SKILL.md is missing."],
    };
  }

  if (!stats.isFile()) {
    return {
      ok: false,
      name: folderName,
      errors: ["SKILL.md must be a regular file."],
    };
  }
  if (stats.size > SKILL_MD_MAX_BYTES) {
    return {
      ok: false,
      name: folderName,
      errors: [`SKILL.md exceeds the ${SKILL_MD_MAX_BYTES} byte size cap.`],
    };
  }

  let raw: string;
  try {
    raw = await fs.readFile(skillFile, "utf8");
  } catch {
    return {
      ok: false,
      name: folderName,
      errors: ["SKILL.md could not be read."],
    };
  }

  const content = validateSkillMarkdown(raw, folderName);
  const errors = content.ok ? [] : [...content.errors];
  errors.push(...(await validateRelativeLinks(skillDir, raw)));
  const unique = uniqueErrors(errors);
  if (unique.length > 0 || !content.ok) {
    return {
      ok: false,
      name: content.name,
      errors: unique.length > 0 ? unique : ["Invalid skill content"],
    };
  }
  return content;
}

export interface SkillRootValidationEntry {
  name: string;
  path: string;
  ok: boolean;
  errors: string[];
}

export async function validateSkillsRoot(
  skillsRoot: string
): Promise<SkillRootValidationEntry[]> {
  let entries;
  try {
    entries = await fs.readdir(skillsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: SkillRootValidationEntry[] = [];
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  for (const folderName of directories) {
    const skillDir = path.join(skillsRoot, folderName);
    const skillFile = path.join(skillDir, "SKILL.md");
    try {
      await fs.access(skillFile);
    } catch {
      continue;
    }
    const validated = await validateSkillDirectory(skillDir);
    results.push({
      name: validated.name,
      path: skillFile,
      ok: validated.ok,
      errors: validated.ok ? [] : validated.errors,
    });
  }
  return results;
}

export async function resolveValidateTarget(targetPath: string): Promise<
  | { kind: "skill"; skillDir: string }
  | { kind: "root"; skillsRoot: string }
  | { kind: "missing"; path: string }
> {
  const resolved = path.resolve(targetPath);
  try {
    const stats = await fs.stat(resolved);
    if (stats.isFile() && path.basename(resolved) === "SKILL.md") {
      return { kind: "skill", skillDir: path.dirname(resolved) };
    }
    if (stats.isDirectory()) {
      try {
        await fs.access(path.join(resolved, "SKILL.md"));
        return { kind: "skill", skillDir: resolved };
      } catch {
        return { kind: "root", skillsRoot: resolved };
      }
    }
  } catch {
    return { kind: "missing", path: resolved };
  }
  return { kind: "missing", path: resolved };
}
