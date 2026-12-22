import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  HIGH_RISK_CAPABILITY_KEYS,
  type AuditLog,
} from "@vanta-prime/policy";
import {
  extractVantaMetadata,
  normalizeAllowedTools,
  parseSkillYaml,
  SKILL_NAME_REGEX,
  SKILL_SCHEMA_VERSION,
  type SkillMetadataValue,
} from "./schema.js";
import { validateSkillMarkdown } from "./validate.js";
import {
  isVerifiedIndexEntry,
  type VerifiedIndexEntry,
} from "./signedIndex.js";
import {
  defaultProvenanceLedgerPath,
  recordImportedSkillDigest,
} from "./provenanceLedger.js";

export const SKILL_IMPORTER_VERSION = "0.1.0";
export const SKILL_PROVENANCE_FILENAME = ".vanta-provenance.json";
export const SKILL_IMPORT_OK = "SKILL_IMPORT_OK";
export const SKILL_IMPORT_REJECTED = "SKILL_IMPORT_REJECTED";
export const SKILL_IMPORT_COLLISION = "SKILL_IMPORT_COLLISION";
export const SKILL_IMPORT_PATH_ESCAPE = "SKILL_IMPORT_PATH_ESCAPE";
export const SKILL_IMPORT_STRICT = "SKILL_IMPORT_STRICT";

const SKIP_DIR_NAMES = new Set([".git", "node_modules"]);
const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const SUSPICIOUS_PATTERNS: Array<{ id: string; pattern: RegExp }> = [
  { id: "child_process", pattern: /\bchild_process\b/ },
  { id: "eval", pattern: /\beval\s*\(/ },
  { id: "function_constructor", pattern: /\bnew\s+Function\s*\(/ },
  { id: "process_binding", pattern: /\bprocess\.binding\s*\(/ },
  { id: "rm_rf", pattern: /\brm\s+-rf\b/ },
  { id: "curl_pipe_shell", pattern: /\bcurl\b[\s\S]{0,80}\|\s*(?:ba)?sh\b/i },
  { id: "wget_pipe_shell", pattern: /\bwget\b[\s\S]{0,80}\|\s*(?:ba)?sh\b/i },
];

export interface SkillProvenanceSidecar {
  importedAt: string;
  sourcePath: string;
  sha256: string;
  declaredCapabilities: string[];
  importerVersion: string;
  schemaVersion?: typeof SKILL_SCHEMA_VERSION;
}

export interface ImportSkillRecord {
  name: string;
  sourcePath: string;
  targetPath: string;
  sha256: string;
  declaredCapabilities: string[];
  flags: string[];
  provenance: SkillProvenanceSidecar;
}

export interface ImportSkipRecord {
  name: string;
  sourcePath: string;
  reason: string;
}

export interface ImportRejectRecord {
  name?: string;
  sourcePath: string;
  reason: string;
  code: string;
}

export interface ImportReport {
  ok: boolean;
  dryRun: boolean;
  imported: ImportSkillRecord[];
  skipped: ImportSkipRecord[];
  rejected: ImportRejectRecord[];
}

export interface ImportSkillLibraryOptions {
  dryRun?: boolean;
  overwrite?: boolean;
  strict?: boolean;
  requireSignedIndex?: boolean;
  verifiedEntries?: readonly VerifiedIndexEntry[];
  audit?: Pick<AuditLog, "append">;
  sessionId?: string;
  agentId?: string;
  workspaceRoot?: string;
  ledgerPath?: string;
}

interface CollectedFile {
  relativePath: string;
  absolutePath: string;
  bytes: Buffer;
}

interface DiscoveredSkill {
  nameHint: string;
  sourceDir: string;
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

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function asStringList(value: unknown): string[] {
  if (typeof value === "string") return normalizeAllowedTools(value);
  if (Array.isArray(value)) {
    return uniqueStrings(
      value.flatMap((item) => (typeof item === "string" ? [item] : []))
    );
  }
  return [];
}

function auditImport(
  options: ImportSkillLibraryOptions,
  input: {
    outcome: "allow" | "block";
    code: string;
    reason: string;
    evidenceSha256?: string;
  }
): void {
  options.audit?.append({
    sessionId: options.sessionId ?? "skills",
    agentId: options.agentId ?? "operator",
    toolName: "skills.import",
    hookId: "skill-importer",
    outcome: input.outcome,
    code: input.code,
    reason: input.reason,
    evidenceSha256: input.evidenceSha256,
  });
}

export function digestFiles(files: CollectedFile[]): string {
  const hash = crypto.createHash("sha256");
  const sorted = [...files].sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath)
  );
  for (const file of sorted) {
    hash.update(file.relativePath);
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function digestSkillDirectory(skillDir: string): string {
  const sourceRootReal = fs.realpathSync(skillDir);
  const collected = collectSkillFiles(skillDir, sourceRootReal);
  if (collected.error) {
    throw new Error(collected.error.reason);
  }
  return digestFiles(collected.files);
}

function collectSkillFiles(
  skillDir: string,
  sourceRootReal: string
): { files: CollectedFile[]; error?: ImportRejectRecord } {
  const files: CollectedFile[] = [];
  const visited = new Set<string>();

  const walk = (current: string): ImportRejectRecord | undefined => {
    let currentReal: string;
    try {
      currentReal = fs.realpathSync(current);
    } catch {
      currentReal = path.resolve(current);
    }
    if (visited.has(currentReal)) {
      return {
        sourcePath: current,
        reason: `Symlink recursion rejected at '${current}'.`,
        code: SKILL_IMPORT_PATH_ESCAPE,
      };
    }
    visited.add(currentReal);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return {
        sourcePath: current,
        reason: "Skill directory could not be read.",
        code: SKILL_IMPORT_REJECTED,
      };
    }

    for (const entry of entries) {
      if (entry.name === SKILL_PROVENANCE_FILENAME) continue;
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      const absolutePath = path.join(current, entry.name);
      const relativePath = path
        .relative(skillDir, absolutePath)
        .split(path.sep)
        .join("/");
      if (
        relativePath.split("/").some((segment) => segment === "..") ||
        relativePath.includes("\0")
      ) {
        return {
          sourcePath: absolutePath,
          reason: `Path traversal rejected for '${relativePath}'.`,
          code: SKILL_IMPORT_PATH_ESCAPE,
        };
      }

      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(absolutePath);
      } catch {
        return {
          sourcePath: absolutePath,
          reason: `Unable to inspect '${relativePath}'.`,
          code: SKILL_IMPORT_REJECTED,
        };
      }

      if (stats.isSymbolicLink()) {
        let real: string;
        try {
          real = fs.realpathSync(absolutePath);
        } catch {
          return {
            sourcePath: absolutePath,
            reason: `Broken symlink '${relativePath}' rejected.`,
            code: SKILL_IMPORT_PATH_ESCAPE,
          };
        }
        if (!isInsideRoot(sourceRootReal, real)) {
          return {
            sourcePath: absolutePath,
            reason: `Symlink '${relativePath}' escapes the source directory.`,
            code: SKILL_IMPORT_PATH_ESCAPE,
          };
        }
        const targetStats = fs.statSync(real);
        if (targetStats.isDirectory()) {
          const nested = walk(real);
          if (nested) return nested;
          continue;
        }
        if (!targetStats.isFile()) {
          return {
            sourcePath: absolutePath,
            reason: `Symlink '${relativePath}' does not resolve to a file.`,
            code: SKILL_IMPORT_PATH_ESCAPE,
          };
        }
        files.push({
          relativePath,
          absolutePath: real,
          bytes: fs.readFileSync(real),
        });
        continue;
      }

      if (stats.isDirectory()) {
        const nested = walk(absolutePath);
        if (nested) return nested;
        continue;
      }
      if (!stats.isFile()) {
        return {
          sourcePath: absolutePath,
          reason: `Unsupported file type at '${relativePath}'.`,
          code: SKILL_IMPORT_REJECTED,
        };
      }

      let realFile: string;
      try {
        realFile = fs.realpathSync(absolutePath);
      } catch {
        realFile = absolutePath;
      }
      if (!isInsideRoot(sourceRootReal, realFile)) {
        return {
          sourcePath: absolutePath,
          reason: `File '${relativePath}' resolves outside the source directory.`,
          code: SKILL_IMPORT_PATH_ESCAPE,
        };
      }
      files.push({
        relativePath,
        absolutePath: realFile,
        bytes: fs.readFileSync(realFile),
      });
    }
    return undefined;
  };

  const error = walk(skillDir);
  return { files, error };
}

function declaredCapabilitiesFromFrontmatter(
  rawFrontmatter: Record<string, unknown>
): string[] {
  const metadata =
    rawFrontmatter.metadata &&
    typeof rawFrontmatter.metadata === "object" &&
    !Array.isArray(rawFrontmatter.metadata)
      ? (rawFrontmatter.metadata as Record<string, SkillMetadataValue>)
      : undefined;
  const vanta = extractVantaMetadata(metadata);
  return uniqueStrings([
    ...asStringList(rawFrontmatter.capabilities),
    ...asStringList(rawFrontmatter.tools),
    ...normalizeAllowedTools(rawFrontmatter["allowed-tools"]),
    ...(vanta?.requestedCapabilities ?? []),
  ]);
}

function scanSkillRisks(
  raw: string,
  declared: string[]
): string[] {
  const flags: string[] = [];
  const declaredSet = new Set(declared);
  for (const capability of HIGH_RISK_CAPABILITY_KEYS) {
    if (!raw.includes(capability)) continue;
    if (!declaredSet.has(capability)) {
      flags.push(`undeclared high-risk capability '${capability}'`);
    } else {
      flags.push(`declared high-risk capability '${capability}'`);
    }
  }
  for (const item of SUSPICIOUS_PATTERNS) {
    if (item.pattern.test(raw)) {
      flags.push(`suspicious pattern '${item.id}'`);
    }
  }
  return flags;
}

function discoverSkills(sourceDir: string): DiscoveredSkill[] {
  const skillFile = path.join(sourceDir, "SKILL.md");
  if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) {
    return [{ nameHint: path.basename(sourceDir), sourceDir }];
  }

  const discovered: DiscoveredSkill[] = [];
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const child = path.join(sourceDir, entry.name);
    const childSkill = path.join(child, "SKILL.md");
    if (fs.existsSync(childSkill) && fs.statSync(childSkill).isFile()) {
      discovered.push({ nameHint: entry.name, sourceDir: child });
    }
  }
  return discovered.sort((a, b) => a.nameHint.localeCompare(b.nameHint));
}

function copyCollectedFiles(targetDir: string, files: CollectedFile[]): void {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const file of files) {
    const dest = path.join(targetDir, file.relativePath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.bytes);
  }
}

/**
 * Import one skill directory or a library root of `<slug>/SKILL.md` folders.
 * Parsing is read-only: no skill code, scripts, or helpers are executed.
 */
export async function importSkillLibrary(
  sourceDir: string,
  targetDir: string,
  options: ImportSkillLibraryOptions = {}
): Promise<ImportReport> {
  const dryRun = options.dryRun === true;
  const overwrite = options.overwrite === true;
  const strict = options.strict !== false;
  const requireSignedIndex = options.requireSignedIndex !== false;
  const report: ImportReport = {
    ok: true,
    dryRun,
    imported: [],
    skipped: [],
    rejected: [],
  };

  const resolvedSource = path.resolve(sourceDir);
  const resolvedTarget = path.resolve(targetDir);

  let sourceRootReal: string;
  try {
    sourceRootReal = fs.realpathSync(resolvedSource);
  } catch {
    const rejected: ImportRejectRecord = {
      sourcePath: resolvedSource,
      reason: `Source directory not found: ${resolvedSource}`,
      code: SKILL_IMPORT_REJECTED,
    };
    report.rejected.push(rejected);
    report.ok = false;
    auditImport(options, {
      outcome: "block",
      code: rejected.code,
      reason: rejected.reason,
    });
    return report;
  }

  if (!fs.statSync(sourceRootReal).isDirectory()) {
    const rejected: ImportRejectRecord = {
      sourcePath: sourceRootReal,
      reason: "Source path must be a directory.",
      code: SKILL_IMPORT_REJECTED,
    };
    report.rejected.push(rejected);
    report.ok = false;
    auditImport(options, {
      outcome: "block",
      code: rejected.code,
      reason: rejected.reason,
    });
    return report;
  }

  const skills = discoverSkills(sourceRootReal);
  if (skills.length === 0) {
    const rejected: ImportRejectRecord = {
      sourcePath: sourceRootReal,
      reason: "No SKILL.md files found in the source directory.",
      code: SKILL_IMPORT_REJECTED,
    };
    report.rejected.push(rejected);
    report.ok = false;
    auditImport(options, {
      outcome: "block",
      code: rejected.code,
      reason: rejected.reason,
    });
    return report;
  }

  if (!dryRun) {
    fs.mkdirSync(resolvedTarget, { recursive: true });
  }

  for (const skill of skills) {
    let skillReal: string;
    try {
      skillReal = fs.realpathSync(skill.sourceDir);
    } catch {
      report.rejected.push({
        name: skill.nameHint,
        sourcePath: skill.sourceDir,
        reason: "Skill directory could not be resolved.",
        code: SKILL_IMPORT_PATH_ESCAPE,
      });
      continue;
    }
    if (!isInsideRoot(sourceRootReal, skillReal)) {
      report.rejected.push({
        name: skill.nameHint,
        sourcePath: skill.sourceDir,
        reason: "Skill directory escapes the source root.",
        code: SKILL_IMPORT_PATH_ESCAPE,
      });
      continue;
    }

    const collected = collectSkillFiles(skillReal, sourceRootReal);
    if (collected.error) {
      report.rejected.push({
        name: skill.nameHint,
        ...collected.error,
      });
      continue;
    }

    const skillMd = collected.files.find((file) => file.relativePath === "SKILL.md");
    if (!skillMd) {
      report.rejected.push({
        name: skill.nameHint,
        sourcePath: skillReal,
        reason: "SKILL.md is missing.",
        code: SKILL_IMPORT_REJECTED,
      });
      continue;
    }

    const raw = skillMd.bytes.toString("utf8");
    const match = raw.match(FRONTMATTER_REGEX);
    let rawFrontmatter: Record<string, unknown> = {};
    if (match) {
      try {
        const parsedYaml: unknown = parseSkillYaml(match[1] ?? "");
        if (parsedYaml && typeof parsedYaml === "object" && !Array.isArray(parsedYaml)) {
          rawFrontmatter = parsedYaml as Record<string, unknown>;
        }
      } catch {
        rawFrontmatter = {};
      }
    }

    const validated = validateSkillMarkdown(raw);
    if (!validated.ok) {
      report.rejected.push({
        name: skill.nameHint,
        sourcePath: skillReal,
        reason: validated.errors.join(" "),
        code: SKILL_IMPORT_REJECTED,
      });
      continue;
    }

    const name = validated.frontmatter.name;
    if (!SKILL_NAME_REGEX.test(name)) {
      report.rejected.push({
        name,
        sourcePath: skillReal,
        reason: `Skill name '${name}' is not a safe slug.`,
        code: SKILL_IMPORT_REJECTED,
      });
      continue;
    }

    const declaredCapabilities = declaredCapabilitiesFromFrontmatter(rawFrontmatter);
    const scanText = collected.files
      .filter((file) =>
        /\.(md|txt|json|ya?ml|js|ts|mjs|cjs)$/i.test(file.relativePath)
      )
      .map((file) => file.bytes.toString("utf8"))
      .join("\n");
    const flags = scanSkillRisks(`${raw}\n${scanText}`, declaredCapabilities);
    const undeclaredOrSuspicious = flags.filter(
      (flag) =>
        flag.startsWith("undeclared high-risk") || flag.startsWith("suspicious pattern")
    );
    if (strict && undeclaredOrSuspicious.length > 0) {
      report.rejected.push({
        name,
        sourcePath: skillReal,
        reason: `Strict import rejected '${name}': ${undeclaredOrSuspicious.join("; ")}`,
        code: SKILL_IMPORT_STRICT,
      });
      continue;
    }

    const sha256 = digestFiles(collected.files);
    if (requireSignedIndex) {
      const verified = (options.verifiedEntries ?? []).find(
        (entry) =>
          isVerifiedIndexEntry(entry) &&
          (entry.id === name || entry.relativePath === name)
      );
      if (!verified || verified.sha256.toLowerCase() !== sha256.toLowerCase()) {
        report.rejected.push({
          name,
          sourcePath: skillReal,
          reason: `INDEX_SIGNATURE_INVALID: skill '${name}' is missing a verified signed-index digest match.`,
          code: "INDEX_SIGNATURE_INVALID",
        });
        continue;
      }
    }
    const targetSkillDir = path.join(resolvedTarget, name);
    const provenance: SkillProvenanceSidecar = {
      importedAt: new Date().toISOString(),
      sourcePath: skillReal,
      sha256,
      declaredCapabilities,
      importerVersion: SKILL_IMPORTER_VERSION,
      schemaVersion: SKILL_SCHEMA_VERSION,
    };

    if (fs.existsSync(targetSkillDir)) {
      if (!overwrite) {
        report.rejected.push({
          name,
          sourcePath: skillReal,
          reason: `Skill '${name}' already exists at the target. Re-run with overwrite to replace it.`,
          code: SKILL_IMPORT_COLLISION,
        });
        continue;
      }
    }

    if (!dryRun) {
      if (fs.existsSync(targetSkillDir) && overwrite) {
        fs.rmSync(targetSkillDir, { recursive: true, force: true });
      }
      copyCollectedFiles(targetSkillDir, collected.files);
      fs.writeFileSync(
        path.join(targetSkillDir, SKILL_PROVENANCE_FILENAME),
        `${JSON.stringify(provenance, null, 2)}\n`
      );
      const workspaceRoot =
        options.workspaceRoot ??
        (path.basename(resolvedTarget) === "skills"
          ? path.dirname(resolvedTarget)
          : resolvedTarget);
      recordImportedSkillDigest({
        ledgerPath: options.ledgerPath ?? defaultProvenanceLedgerPath(workspaceRoot),
        name,
        skillDir: targetSkillDir,
        workspaceRoot,
        sha256,
        importedAt: provenance.importedAt,
      });
    }

    report.imported.push({
      name,
      sourcePath: skillReal,
      targetPath: targetSkillDir,
      sha256,
      declaredCapabilities,
      flags,
      provenance,
    });
  }

  report.ok = report.rejected.length === 0;
  if (report.imported.length > 0) {
    auditImport(options, {
      outcome: "allow",
      code: SKILL_IMPORT_OK,
      reason: `${dryRun ? "Dry-run imported" : "Imported"} ${report.imported.length} skill${
        report.imported.length === 1 ? "" : "s"
      }.`,
      evidenceSha256: report.imported[0]?.sha256,
    });
  }
  if (report.rejected.length > 0) {
    auditImport(options, {
      outcome: "block",
      code: report.rejected[0]?.code ?? SKILL_IMPORT_REJECTED,
      reason: `Rejected ${report.rejected.length} skill import${
        report.rejected.length === 1 ? "" : "s"
      }.`,
    });
  }
  return report;
}
