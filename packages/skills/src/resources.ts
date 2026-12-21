import fs from "node:fs/promises";
import path from "node:path";

/** Maximum skill resource size returned to the model (64 KiB). */
export const SKILL_RESOURCE_MAX_BYTES = 64 * 1024;

export type SkillResourceErrorCode =
  | "SKILL_NOT_FOUND"
  | "SKILL_RESOURCE_PATH_INVALID"
  | "SKILL_RESOURCE_NOT_FOUND"
  | "SKILL_RESOURCE_NOT_FILE"
  | "SKILL_RESOURCE_SYMLINK_ESCAPE"
  | "SKILL_RESOURCE_TOO_LARGE";

export type SkillResourceReadResult =
  | {
      ok: true;
      skill: string;
      path: string;
      content: string;
      bytes: number;
    }
  | {
      ok: false;
      code: SkillResourceErrorCode;
      reason: string;
    };

function fail(
  code: SkillResourceErrorCode,
  reason: string
): SkillResourceReadResult {
  return { ok: false, code, reason };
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

/**
 * Validate a skill-relative resource path. Rejects empty values, NUL bytes,
 * absolute paths, and `..` traversal before any filesystem lookup.
 */
export function validateSkillResourcePath(
  relativePath: string
): SkillResourceReadResult | { ok: true; path: string } {
  if (typeof relativePath !== "string" || relativePath.trim().length === 0) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must be a non-empty relative path."
    );
  }
  if (relativePath.includes("\0")) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must not contain null bytes."
    );
  }
  if (path.isAbsolute(relativePath) || /^[A-Za-z]:[\\/]/.test(relativePath)) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must be relative to the skill directory, not absolute."
    );
  }

  const segments = relativePath.split(/[\\/]+/).filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must be a non-empty relative path."
    );
  }
  if (segments.some((segment) => segment === "..")) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must not contain '..' traversal segments."
    );
  }
  if (segments.some((segment) => segment === ".")) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must not contain '.' segments."
    );
  }

  return { ok: true, path: segments.join("/") };
}

export async function readConfinedSkillResource(input: {
  skillName: string;
  skillDir: string;
  relativePath: string;
  maxBytes?: number;
}): Promise<SkillResourceReadResult> {
  const validated = validateSkillResourcePath(input.relativePath);
  if (!validated.ok) return validated;

  const maxBytes = input.maxBytes ?? SKILL_RESOURCE_MAX_BYTES;
  let skillRootReal: string;
  try {
    skillRootReal = await fs.realpath(input.skillDir);
  } catch {
    return fail("SKILL_NOT_FOUND", `Skill not found: '${input.skillName}'`);
  }

  const candidate = path.resolve(skillRootReal, validated.path);
  if (!isInsideRoot(skillRootReal, candidate)) {
    return fail(
      "SKILL_RESOURCE_PATH_INVALID",
      "Resource path must stay inside the skill directory."
    );
  }

  let stats;
  try {
    stats = await fs.lstat(candidate);
  } catch {
    return fail(
      "SKILL_RESOURCE_NOT_FOUND",
      `Skill resource not found: '${validated.path}'`
    );
  }

  let targetReal: string;
  try {
    targetReal = await fs.realpath(candidate);
  } catch {
    return fail(
      "SKILL_RESOURCE_NOT_FOUND",
      `Skill resource not found: '${validated.path}'`
    );
  }

  if (!isInsideRoot(skillRootReal, targetReal)) {
    return fail(
      "SKILL_RESOURCE_SYMLINK_ESCAPE",
      "Skill resource resolves outside the skill directory."
    );
  }

  if (stats.isSymbolicLink()) {
    const realStats = await fs.stat(targetReal);
    if (!realStats.isFile()) {
      return fail(
        "SKILL_RESOURCE_NOT_FILE",
        "Skill resource must be a regular file."
      );
    }
    if (realStats.size > maxBytes) {
      return fail(
        "SKILL_RESOURCE_TOO_LARGE",
        `Skill resource exceeds the ${maxBytes} byte size cap.`
      );
    }
  } else if (!stats.isFile()) {
    return fail(
      "SKILL_RESOURCE_NOT_FILE",
      "Skill resource must be a regular file."
    );
  } else if (stats.size > maxBytes) {
    return fail(
      "SKILL_RESOURCE_TOO_LARGE",
      `Skill resource exceeds the ${maxBytes} byte size cap.`
    );
  }

  const content = await fs.readFile(targetReal, "utf8");
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > maxBytes) {
    return fail(
      "SKILL_RESOURCE_TOO_LARGE",
      `Skill resource exceeds the ${maxBytes} byte size cap.`
    );
  }

  return {
    ok: true,
    skill: input.skillName,
    path: validated.path,
    content,
    bytes,
  };
}
