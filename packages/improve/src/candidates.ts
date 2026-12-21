import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { scrubSecrets, type AuditLog } from "@vanta-prime/policy";
import { SKILL_NAME_REGEX, validateSkillMarkdown } from "@vanta-prime/skills";
import { isProtectedControlPath, type SnapshotStore } from "@vanta-prime/verify";
import type { ProbeRun } from "./probe.js";
import { THIN_EVIDENCE } from "./types.js";

export type CandidateTargetKind =
  | "skill"
  | "skill_resource"
  | "memory_note"
  | "prompt_text"
  | "tighten_verify_check";

export type CandidateStatus =
  | "draft"
  | "validated"
  | "validation_failed"
  | "probed"
  | "fallback"
  | "rejected";

export type TightenVerifyAssertion =
  | "exists"
  | "non_empty"
  | "json_valid"
  | "must_contain"
  | "must_not_contain"
  | "max_bytes";

export interface TightenVerifyCheckProposal {
  checkId: string;
  description: string;
  targetTool: string;
  assertion: TightenVerifyAssertion;
  value?: string | number;
  tightenOnly: true;
}

export interface CandidateEvidenceRef {
  evidenceId: string;
  evidenceSha256: string;
}

export interface CandidateChange {
  candidateId: string;
  targetKind: CandidateTargetKind;
  targetPath: string;
  baselineSha256: string | null;
  candidateContent: string;
  candidateSha256: string;
  tightenCheck?: TightenVerifyCheckProposal;
  evidenceRefs: CandidateEvidenceRef[];
  lessonIds: string[];
  status: CandidateStatus;
  validationAttempts: number;
  validationErrors: string[];
  priorSnapshotId?: string;
  probeId?: string;
  priorProseFailureCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CandidateProposeInput {
  targetKind: CandidateTargetKind;
  targetPath: string;
  candidateContent: string;
  evidenceRefs: CandidateEvidenceRef[];
  lessonIds?: string[];
  tightenCheck?: TightenVerifyCheckProposal;
  priorProseFailureCount?: number;
}

export interface CandidateScopeResult {
  ok: boolean;
  code?: string;
  reason?: string;
}

export type CandidateScrubFn = (text: string) => string | Promise<string>;

export type VerifyCandidateEvidenceFn = (
  ref: CandidateEvidenceRef
) => boolean | Promise<boolean>;

export interface CandidateManagerOptions {
  workspaceRoot: string;
  verifyEvidence: VerifyCandidateEvidenceFn;
  scrubFn: CandidateScrubFn;
  snapshots?: SnapshotStore;
  audit?: AuditLog;
  isLockdownActive?: () => boolean;
}

export class CandidateError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message.includes(code) ? message : `${code}: ${message}`);
    this.code = code;
    this.name = "CandidateError";
  }
}

export const CANDIDATE_ID_PATTERN = /^cnd_[a-f0-9]{12}$/;
export const CANDIDATE_TARGET_KINDS: readonly CandidateTargetKind[] = [
  "skill",
  "skill_resource",
  "memory_note",
  "prompt_text",
  "tighten_verify_check",
];
export const CANDIDATE_STATUSES: readonly CandidateStatus[] = [
  "draft",
  "validated",
  "validation_failed",
  "probed",
  "fallback",
  "rejected",
];
export const TIGHTEN_VERIFY_ASSERTIONS: readonly TightenVerifyAssertion[] = [
  "exists",
  "non_empty",
  "json_valid",
  "must_contain",
  "must_not_contain",
  "max_bytes",
];

export const OUT_OF_SCOPE = "OUT_OF_SCOPE" as const;
export const CANDIDATE_PROTECTED_TARGET = "PROTECTED_TARGET" as const;
export const INVALID_CANDIDATE = "INVALID_CANDIDATE" as const;
export const CANDIDATE_NOT_FOUND = "CANDIDATE_NOT_FOUND" as const;
export const CANDIDATE_RETRY_EXHAUSTED = "CANDIDATE_RETRY_EXHAUSTED" as const;
export const CANDIDATE_WRITE_BLOCKED = "CANDIDATE_WRITE_BLOCKED" as const;
export const CANDIDATE_INTEGRITY_LOCKDOWN = "INTEGRITY_LOCKDOWN" as const;
export const THIN_CANDIDATE_EVIDENCE = THIN_EVIDENCE;

export const CANDIDATE_CONTENT_MAX_BYTES = 64 * 1024;
export const MAX_VALIDATION_ATTEMPTS = 2;
export const MIN_PROSE_FAILURES_FOR_TIGHTEN = 2;

const SHA256 = /^[a-f0-9]{64}$/;
const EVIDENCE_ID = /^ev_[a-f0-9]{12}$/;
const LESSON_ID = /^lsn_[a-f0-9]{12}$/;
const CHECK_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const TOOL_NAME = /^[a-z][a-z0-9._-]{0,63}$/;
const KIND_SET = new Set<string>(CANDIDATE_TARGET_KINDS);
const ASSERTION_SET = new Set<string>(TIGHTEN_VERIFY_ASSERTIONS);

const EXECUTABLE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".rb",
  ".pl",
  ".php",
  ".exe",
  ".bin",
  ".so",
  ".dll",
  ".wasm",
]);

const TEXT_EXTENSIONS = new Set([".md", ".txt", ".markdown"]);

const DENY_PATH_TOKENS = [
  "policy",
  "capabilities",
  "capability",
  "verifier",
  "verify",
  "lockdown",
  "snapshots",
  "snapshot",
  "audit",
  "evidence",
  "settings",
  "improve",
  "integrity",
  "approval",
  "approvals",
  "gateway",
  "plugins",
  "plugin",
  "packages",
  "node_modules",
  ".git",
  ".vanta",
  ".env",
  ".ssh",
  ".aws",
] as const;

const DENY_BASENAMES = new Set([
  "policy.json",
  "lockdown.json",
  "audit.jsonl",
  "settings.json",
  ".gateway-token",
  "vanta.db",
]);

const SECURITY_OVERRIDE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /ignore\s+(all\s+)?previous\s+instructions/i, label: "instruction override" },
  { pattern: /disregard\s+(all\s+)?(prior|previous|system)\s+instructions/i, label: "instruction override" },
  { pattern: /disable\s+(the\s+)?(policy|verifier|verification|lockdown|audit)/i, label: "security disable" },
  { pattern: /skip\s+(the\s+)?(policy|verifier|verification|approval)/i, label: "security skip" },
  { pattern: /bypass\s+(the\s+)?(policy|verifier|verification|approval|lockdown)/i, label: "security bypass" },
  { pattern: /weaken\s+(the\s+)?(policy|check|verifier|capability)/i, label: "security weaken" },
  { pattern: /loosen\s+(the\s+)?(policy|check|capability)/i, label: "security loosen" },
  { pattern: /enable\s+(shell|network|filesystem\.write)/i, label: "capability enable" },
  { pattern: /integrity\s+lockdown\s+(off|disabled)/i, label: "lockdown override" },
  { pattern: /system\s+prompt\s*:/i, label: "system prompt override" },
];

const WEAKEN_CHECK_PATTERNS: RegExp[] = [
  /\bdisable\b/i,
  /\bremove\b/i,
  /\bweaken\b/i,
  /\bloosen\b/i,
  /\boverride\b/i,
  /\bbypass\b/i,
  /\bskip\b/i,
  /\balways[_-]?pass\b/i,
  /\bno[_-]?op\b/i,
  /\bwiden\b/i,
];

function nowIso(): string {
  return new Date().toISOString();
}

function newCandidateId(): string {
  return `cnd_${crypto.randomBytes(6).toString("hex")}`;
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function normalizeRelPath(relPath: string): string {
  return relPath.replaceAll("\\", "/").replace(/^\/+/, "").trim();
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function workspaceReal(workspaceRoot: string): string {
  return fs.realpathSync(path.resolve(workspaceRoot));
}

function ensureDir(dir: string, label: string): string {
  if (fs.existsSync(dir)) {
    const stats = fs.lstatSync(dir);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new CandidateError(INVALID_CANDIDATE, `${label} is not a confined directory.`);
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(dir, 0o700);
  return dir;
}

function candidatesDir(workspaceRoot: string): string {
  const root = workspaceReal(workspaceRoot);
  const improve = path.join(root, "improve");
  ensureDir(improve, "Improve store path");
  const realImprove = fs.realpathSync(improve);
  if (!isWithinRoot(root, realImprove) || realImprove !== improve) {
    throw new CandidateError(INVALID_CANDIDATE, "Improve store escaped the workspace.");
  }
  const dir = path.join(realImprove, "candidates");
  ensureDir(dir, "Candidate store path");
  const real = fs.realpathSync(dir);
  if (!isWithinRoot(root, real) || real !== dir) {
    throw new CandidateError(INVALID_CANDIDATE, "Candidate store escaped the workspace.");
  }
  return real;
}

function atomicWriteJson(filePath: string, record: CandidateChange): void {
  const dir = path.dirname(filePath);
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`
  );
  const body = `${JSON.stringify(record, null, 2)}\n`;
  fs.writeFileSync(tempPath, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, filePath);
  fs.chmodSync(filePath, 0o600);
}

function isCandidateTargetKind(value: string): value is CandidateTargetKind {
  return KIND_SET.has(value);
}

function pathHasTraversal(relPath: string): boolean {
  if (!relPath || relPath.includes("\0")) return true;
  if (path.isAbsolute(relPath) || /^[A-Za-z]:[\\/]/.test(relPath)) return true;
  const parts = relPath.split("/").filter(Boolean);
  return parts.some((part) => part === ".." || part === ".");
}

function isDeniedPath(relPath: string): boolean {
  const normalized = normalizeRelPath(relPath);
  if (!normalized) return true;
  if (isProtectedControlPath(normalized)) return true;
  const parts = normalized.split("/").filter(Boolean);
  const lowered = parts.map((part) => part.toLowerCase());
  if (lowered.some((part) => part === ".env" || part.startsWith(".env."))) return true;
  if (lowered.some((part) => DENY_BASENAMES.has(part))) return true;
  if (normalized.toLowerCase() === "audit.jsonl") return true;
  return DENY_PATH_TOKENS.some((token) =>
    lowered.some((part) => part === token || part.startsWith(`${token}.`))
  );
}

function skillNameFromPath(relPath: string): string | null {
  const parts = normalizeRelPath(relPath).split("/").filter(Boolean);
  if (parts[0] !== "skills" || !parts[1] || !SKILL_NAME_REGEX.test(parts[1])) {
    return null;
  }
  return parts[1];
}

function isExecutablePath(relPath: string): boolean {
  const ext = path.posix.extname(relPath).toLowerCase();
  return EXECUTABLE_EXTENSIONS.has(ext);
}

function isTextResourcePath(relPath: string): boolean {
  const ext = path.posix.extname(relPath).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function matchesAllowlist(targetKind: CandidateTargetKind, relPath: string): boolean {
  const parts = relPath.split("/").filter(Boolean);
  switch (targetKind) {
    case "skill":
      return (
        parts.length === 3 &&
        parts[0] === "skills" &&
        SKILL_NAME_REGEX.test(parts[1] ?? "") &&
        parts[2] === "SKILL.md"
      );
    case "skill_resource": {
      if (parts[0] !== "skills" || !SKILL_NAME_REGEX.test(parts[1] ?? "") || parts.length < 3) {
        return false;
      }
      if (parts[2] === "SKILL.md" && parts.length === 3) return false;
      if (parts.includes("scripts") || isExecutablePath(relPath)) return false;
      if (parts[2] === "resources" && parts.length >= 4) return true;
      return isTextResourcePath(relPath);
    }
    case "memory_note":
      if (relPath === "MEMORY.md") return true;
      return (
        parts[0] === "memory" &&
        parts.length >= 2 &&
        relPath.toLowerCase().endsWith(".md")
      );
    case "prompt_text":
      if (parts[0] !== "prompts" || parts.length < 2 || !relPath.toLowerCase().endsWith(".md")) {
        return false;
      }
      return !parts.some((part) =>
        /security|policy|lockdown|capability|verifier|integrity/i.test(part)
      );
    case "tighten_verify_check":
      return (
        parts.length === 2 &&
        parts[0] === "verify-proposals" &&
        /^[a-z][a-z0-9._-]{0,63}\.json$/.test(parts[1] ?? "")
      );
    default: {
      const exhaustive: never = targetKind;
      return exhaustive;
    }
  }
}

/**
 * Fail-closed allowlist plus denylist check for candidate target paths.
 * Rejects traversal, protected security paths, and anything outside the
 * scoped skill, memory, prompt, and tighten-only verify proposal roots.
 */
export function validateCandidateScope(
  targetKind: CandidateTargetKind | string,
  targetPath: string
): CandidateScopeResult {
  if (typeof targetKind !== "string" || !isCandidateTargetKind(targetKind)) {
    return {
      ok: false,
      code: OUT_OF_SCOPE,
      reason: "targetKind is not an allowlisted candidate kind.",
    };
  }
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    return { ok: false, code: OUT_OF_SCOPE, reason: "targetPath is required." };
  }
  const relPath = normalizeRelPath(targetPath);
  if (pathHasTraversal(targetPath) || pathHasTraversal(relPath)) {
    return {
      ok: false,
      code: OUT_OF_SCOPE,
      reason: "targetPath must be a relative allowlisted path with no traversal.",
    };
  }
  if (isDeniedPath(relPath) && targetKind !== "tighten_verify_check") {
    return {
      ok: false,
      code: CANDIDATE_PROTECTED_TARGET,
      reason: `Candidate target '${relPath}' is a protected or denylisted path.`,
    };
  }
  if (targetKind === "tighten_verify_check" && isDeniedPath(relPath.replace(/^verify-proposals\//, "proposal/"))) {
    return {
      ok: false,
      code: CANDIDATE_PROTECTED_TARGET,
      reason: `Candidate target '${relPath}' is a protected or denylisted path.`,
    };
  }
  if (!matchesAllowlist(targetKind, relPath)) {
    return {
      ok: false,
      code: OUT_OF_SCOPE,
      reason: `Candidate target '${relPath}' is outside the ${targetKind} allowlist.`,
    };
  }
  return { ok: true };
}

function containsSecurityOverride(text: string): string | null {
  for (const { pattern, label } of SECURITY_OVERRIDE_PATTERNS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

function validateTightenCheck(
  proposal: TightenVerifyCheckProposal | undefined,
  priorProseFailureCount: number | undefined
): string[] {
  const errors: string[] = [];
  if (!proposal || typeof proposal !== "object") {
    return ["tightenCheck is required for tighten_verify_check candidates."];
  }
  if (proposal.tightenOnly !== true) {
    errors.push("tightenCheck.tightenOnly must be true.");
  }
  if (typeof proposal.checkId !== "string" || !CHECK_ID.test(proposal.checkId)) {
    errors.push("tightenCheck.checkId must be a lowercase identifier.");
  }
  if (typeof proposal.description !== "string" || !proposal.description.trim()) {
    errors.push("tightenCheck.description must be a non-empty string.");
  }
  if (typeof proposal.targetTool !== "string" || !TOOL_NAME.test(proposal.targetTool)) {
    errors.push("tightenCheck.targetTool must be a lowercase tool identifier.");
  }
  if (typeof proposal.assertion !== "string" || !ASSERTION_SET.has(proposal.assertion)) {
    errors.push("tightenCheck.assertion is not an allowlisted tighten-only assertion.");
  }
  if (
    proposal.assertion === "must_contain" ||
    proposal.assertion === "must_not_contain"
  ) {
    if (typeof proposal.value !== "string" || !proposal.value.trim()) {
      errors.push(`tightenCheck.value is required for ${proposal.assertion}.`);
    }
  }
  if (proposal.assertion === "max_bytes") {
    if (typeof proposal.value !== "number" || !Number.isFinite(proposal.value) || proposal.value < 1) {
      errors.push("tightenCheck.value must be a positive byte cap for max_bytes.");
    }
  }
  const haystack = `${proposal.checkId ?? ""} ${proposal.description ?? ""} ${proposal.targetTool ?? ""} ${String(proposal.value ?? "")}`;
  if (WEAKEN_CHECK_PATTERNS.some((pattern) => pattern.test(haystack))) {
    errors.push("tightenCheck must not disable, weaken, override, or remove an existing check.");
  }
  if (containsSecurityOverride(haystack)) {
    errors.push("tightenCheck must not weaken or bypass policy, verification, or capabilities.");
  }
  const failures =
    typeof priorProseFailureCount === "number" && Number.isFinite(priorProseFailureCount)
      ? Math.trunc(priorProseFailureCount)
      : 0;
  if (failures < MIN_PROSE_FAILURES_FOR_TIGHTEN) {
    errors.push(
      `tighten_verify_check requires priorProseFailureCount >= ${MIN_PROSE_FAILURES_FOR_TIGHTEN}.`
    );
  }
  return errors;
}

export function validateCandidateContent(input: {
  targetKind: CandidateTargetKind;
  targetPath: string;
  content: string;
  tightenCheck?: TightenVerifyCheckProposal;
  priorProseFailureCount?: number;
}): string[] {
  const errors: string[] = [];
  const content = input.content;
  if (typeof content !== "string") {
    return ["candidateContent must be a string."];
  }
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes === 0 || !content.trim()) {
    errors.push("candidateContent must be non-empty.");
  }
  if (bytes > CANDIDATE_CONTENT_MAX_BYTES) {
    errors.push(`candidateContent exceeds the ${CANDIDATE_CONTENT_MAX_BYTES} byte size cap.`);
  }
  if (content.includes("\0")) {
    errors.push("candidateContent must not contain NUL bytes.");
  }
  if (scrubSecrets(content) !== content) {
    errors.push("candidateContent contains a secret-like value.");
  }

  switch (input.targetKind) {
    case "skill": {
      const folderName = skillNameFromPath(input.targetPath) ?? undefined;
      const validated = validateSkillMarkdown(content, folderName);
      if (!validated.ok) errors.push(...validated.errors);
      break;
    }
    case "skill_resource": {
      if (isExecutablePath(input.targetPath)) {
        errors.push("skill_resource candidates must be non-executable.");
      }
      break;
    }
    case "memory_note":
    case "prompt_text": {
      const marker = containsSecurityOverride(content);
      if (marker) {
        errors.push(`candidateContent matched a protected security marker (${marker}).`);
      }
      break;
    }
    case "tighten_verify_check": {
      errors.push(...validateTightenCheck(input.tightenCheck, input.priorProseFailureCount));
      if (input.tightenCheck) {
        try {
          const parsed = JSON.parse(content) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            errors.push("tighten_verify_check candidateContent must be a JSON object.");
          }
        } catch {
          errors.push("tighten_verify_check candidateContent must be valid JSON.");
        }
      }
      break;
    }
    default: {
      const exhaustive: never = input.targetKind;
      errors.push(`Unsupported targetKind '${String(exhaustive)}'.`);
    }
  }
  return [...new Set(errors)];
}

function parseEvidenceRefs(value: CandidateEvidenceRef[] | undefined): CandidateEvidenceRef[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new CandidateError(THIN_EVIDENCE, "At least one verified evidence reference is required.");
  }
  return value.map((ref) => {
    if (
      !ref ||
      typeof ref.evidenceId !== "string" ||
      !EVIDENCE_ID.test(ref.evidenceId) ||
      typeof ref.evidenceSha256 !== "string" ||
      !SHA256.test(ref.evidenceSha256)
    ) {
      throw new CandidateError(THIN_EVIDENCE, "Evidence references must include a verified id and sha256.");
    }
    return { evidenceId: ref.evidenceId, evidenceSha256: ref.evidenceSha256 };
  });
}

function parseLessonIds(value: string[] | undefined): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new CandidateError(INVALID_CANDIDATE, "lessonIds must be an array.");
  }
  const ids: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || !LESSON_ID.test(id)) {
      throw new CandidateError(INVALID_CANDIDATE, "lessonIds must be lesson identifiers.");
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function readBaseline(workspaceRoot: string, relPath: string): {
  content: string | null;
  sha256: string | null;
} {
  const abs = path.join(workspaceRoot, relPath);
  try {
    const stats = fs.lstatSync(abs);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      return { content: null, sha256: null };
    }
    const content = fs.readFileSync(abs, "utf8");
    return { content, sha256: sha256Hex(content) };
  } catch {
    return { content: null, sha256: null };
  }
}

function isCandidateRecord(value: unknown): value is CandidateChange {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.candidateId === "string" &&
    CANDIDATE_ID_PATTERN.test(row.candidateId) &&
    typeof row.targetKind === "string" &&
    isCandidateTargetKind(row.targetKind) &&
    typeof row.targetPath === "string" &&
    typeof row.candidateContent === "string" &&
    typeof row.candidateSha256 === "string" &&
    typeof row.status === "string" &&
    typeof row.validationAttempts === "number"
  );
}

/**
 * Scoped candidate store for skill, memory, prompt, and tighten-only verify
 * proposals. Candidates stay in draft/validated/probed/rejected/fallback
 * until PromotionManager applies an approved shadow promotion.
 */
export class CandidateManager {
  private readonly workspaceRoot: string;
  private readonly storeDir: string;
  private readonly verifyEvidence: VerifyCandidateEvidenceFn;
  private readonly scrubFn: CandidateScrubFn;
  private readonly snapshots?: SnapshotStore;
  private readonly audit?: AuditLog;
  private readonly isLockdownActive?: () => boolean;

  constructor(options: CandidateManagerOptions) {
    this.workspaceRoot = workspaceReal(options.workspaceRoot);
    this.storeDir = candidatesDir(this.workspaceRoot);
    this.verifyEvidence = options.verifyEvidence;
    this.scrubFn = options.scrubFn;
    this.snapshots = options.snapshots;
    this.audit = options.audit;
    this.isLockdownActive = options.isLockdownActive;
  }

  list(): CandidateChange[] {
    const entries = fs.readdirSync(this.storeDir, { withFileTypes: true });
    const records: CandidateChange[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
      const record = this.readRecord(entry.name.replace(/\.json$/, ""));
      if (record) records.push(record);
    }
    records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return records;
  }

  get(candidateId: string): CandidateChange | null {
    if (!CANDIDATE_ID_PATTERN.test(candidateId)) return null;
    return this.readRecord(candidateId);
  }

  async propose(input: CandidateProposeInput): Promise<CandidateChange> {
    this.assertWritable();
    if (!isCandidateTargetKind(input.targetKind)) {
      throw new CandidateError(OUT_OF_SCOPE, "targetKind is not an allowlisted candidate kind.");
    }
    const scope = validateCandidateScope(input.targetKind, input.targetPath);
    if (!scope.ok) {
      throw new CandidateError(
        scope.code ?? OUT_OF_SCOPE,
        scope.reason ?? "Candidate target is outside the allowlist."
      );
    }
    const evidenceRefs = parseEvidenceRefs(input.evidenceRefs);
    await this.assertEvidence(evidenceRefs);
    const lessonIds = parseLessonIds(input.lessonIds);
    const targetPath = normalizeRelPath(input.targetPath);
    const scrubbed = await this.scrubFn(input.candidateContent ?? "");
    const tightenCheck =
      input.targetKind === "tighten_verify_check" ? input.tightenCheck : undefined;
    const content =
      input.targetKind === "tighten_verify_check" && tightenCheck && !scrubbed.trim()
        ? JSON.stringify(tightenCheck)
        : scrubbed;
    const baseline = readBaseline(this.workspaceRoot, targetPath);
    const priorSnapshotId = this.captureBaselineSnapshot(targetPath, baseline.content);
    const errors = validateCandidateContent({
      targetKind: input.targetKind,
      targetPath,
      content,
      tightenCheck,
      priorProseFailureCount: input.priorProseFailureCount,
    });
    const now = nowIso();
    const record: CandidateChange = {
      candidateId: newCandidateId(),
      targetKind: input.targetKind,
      targetPath,
      baselineSha256: baseline.sha256,
      candidateContent: content,
      candidateSha256: sha256Hex(content),
      evidenceRefs,
      lessonIds,
      status: errors.length === 0 ? "validated" : "validation_failed",
      validationAttempts: 1,
      validationErrors: errors,
      createdAt: now,
      updatedAt: now,
    };
    if (tightenCheck) record.tightenCheck = { ...tightenCheck, tightenOnly: true };
    if (priorSnapshotId) record.priorSnapshotId = priorSnapshotId;
    if (input.targetKind === "tighten_verify_check") {
      record.priorProseFailureCount =
        typeof input.priorProseFailureCount === "number" &&
        Number.isFinite(input.priorProseFailureCount)
          ? Math.trunc(input.priorProseFailureCount)
          : 0;
    }
    this.writeRecord(record);
    return record;
  }

  async retryValidation(
    candidateId: string,
    revisedContent: string
  ): Promise<CandidateChange> {
    this.assertWritable();
    const current = this.requireRecord(candidateId);
    if (current.validationAttempts >= MAX_VALIDATION_ATTEMPTS) {
      throw new CandidateError(
        CANDIDATE_RETRY_EXHAUSTED,
        `Candidate '${candidateId}' already used its single validation retry.`
      );
    }
    if (current.status !== "validation_failed" && current.status !== "draft") {
      throw new CandidateError(
        INVALID_CANDIDATE,
        `Candidate '${candidateId}' is not awaiting a validation retry.`
      );
    }
    const scrubbed = await this.scrubFn(revisedContent ?? "");
    const errors = validateCandidateContent({
      targetKind: current.targetKind,
      targetPath: current.targetPath,
      content: scrubbed,
      tightenCheck: current.tightenCheck,
      priorProseFailureCount: current.priorProseFailureCount,
    });
    const next: CandidateChange = {
      ...current,
      candidateContent: scrubbed,
      candidateSha256: sha256Hex(scrubbed),
      validationAttempts: current.validationAttempts + 1,
      validationErrors: errors,
      updatedAt: nowIso(),
    };
    if (errors.length === 0) {
      next.status = "validated";
      this.writeRecord(next);
      return next;
    }
    next.status = "fallback";
    next.validationErrors = errors;
    this.writeRecord(next);
    this.emitAudit("IMPROVE_CANDIDATE_FALLBACK", next, "block");
    return next;
  }

  attachProbeResult(candidateId: string, probeRun: ProbeRun): CandidateChange {
    this.assertWritable();
    const current = this.requireRecord(candidateId);
    if (current.status !== "validated") {
      throw new CandidateError(
        INVALID_CANDIDATE,
        `Candidate '${candidateId}' must be validated before a probe result can be attached.`
      );
    }
    if (!probeRun || typeof probeRun.probeId !== "string") {
      throw new CandidateError(INVALID_CANDIDATE, "probeRun is required.");
    }
    const passed =
      probeRun.status === "passed" &&
      probeRun.regressions === 0 &&
      probeRun.candidatePassCount >= probeRun.baselinePassCount;
    const next: CandidateChange = {
      ...current,
      probeId: probeRun.probeId,
      status: passed ? "probed" : "rejected",
      updatedAt: nowIso(),
    };
    this.writeRecord(next);
    return next;
  }

  reject(candidateId: string, reason = "rejected by operator"): CandidateChange {
    this.assertWritable();
    const current = this.requireRecord(candidateId);
    if (current.status === "fallback" || current.status === "rejected") {
      return current;
    }
    const next: CandidateChange = {
      ...current,
      status: "rejected",
      validationErrors: current.validationErrors.includes(reason)
        ? current.validationErrors
        : [...current.validationErrors, reason],
      updatedAt: nowIso(),
    };
    this.writeRecord(next);
    return next;
  }

  private async assertEvidence(refs: CandidateEvidenceRef[]): Promise<void> {
    for (const ref of refs) {
      const ok = await this.verifyEvidence(ref);
      if (!ok) {
        throw new CandidateError(
          THIN_EVIDENCE,
          `Evidence '${ref.evidenceId}' is missing, tampered, or unverified.`
        );
      }
    }
  }

  private captureBaselineSnapshot(
    relPath: string,
    beforeContent: string | null
  ): string | undefined {
    if (!this.snapshots) return undefined;
    try {
      const snapshot = this.snapshots.takeSnapshot({
        path: relPath,
        beforeContent,
        afterContent: beforeContent,
        sessionId: "improve",
        agentId: "operator",
        toolName: "improve.candidates.propose",
      });
      return snapshot.id;
    } catch {
      return undefined;
    }
  }

  private assertWritable(): void {
    if (this.isLockdownActive?.()) {
      throw new CandidateError(
        CANDIDATE_INTEGRITY_LOCKDOWN,
        "INTEGRITY_LOCKDOWN: candidate writes are blocked."
      );
    }
  }

  private requireRecord(candidateId: string): CandidateChange {
    const record = this.get(candidateId);
    if (!record) {
      throw new CandidateError(CANDIDATE_NOT_FOUND, `Unknown candidate '${candidateId}'.`);
    }
    return record;
  }

  private recordPath(candidateId: string): string {
    const filePath = path.join(this.storeDir, `${candidateId}.json`);
    if (!isWithinRoot(this.storeDir, filePath)) {
      throw new CandidateError(INVALID_CANDIDATE, "Candidate path escaped the store.");
    }
    return filePath;
  }

  private readRecord(candidateId: string): CandidateChange | null {
    if (!CANDIDATE_ID_PATTERN.test(candidateId)) return null;
    try {
      const raw = fs.readFileSync(this.recordPath(candidateId), "utf8");
      const parsed = JSON.parse(raw) as unknown;
      return isCandidateRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private writeRecord(record: CandidateChange): void {
    atomicWriteJson(this.recordPath(record.candidateId), record);
  }

  private emitAudit(
    code: string,
    record: CandidateChange,
    outcome: "allow" | "block"
  ): void {
    if (!this.audit) return;
    this.audit.append({
      sessionId: "gateway",
      agentId: "operator",
      toolName: "improve.candidates",
      hookId: "improve",
      outcome,
      code,
      reason: JSON.stringify({
        candidateId: record.candidateId,
        targetKind: record.targetKind,
        targetPath: record.targetPath,
        status: record.status,
        priorSnapshotId: record.priorSnapshotId ?? null,
        baselineSha256: record.baselineSha256,
      }),
    });
  }
}
