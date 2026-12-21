import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PolicyEngine } from "@vanta-prime/policy";
import {
  classifyFailure,
  formatFailureTelemetry,
  type FailureClass,
} from "./failure-taxonomy.js";
import { isProtectedControlPath } from "./protectedPaths.js";

export type ArtifactCheckName =
  | "exists"
  | "nonEmpty"
  | "sha256"
  | "jsonSchema"
  | "skillValidation"
  | "citationCheck"
  | "expectedSha256"
  | "maxBytes"
  | "mustContain"
  | "mustNotContain";

export interface SkillValidationHookResult {
  ok: boolean;
  errors?: string[];
}

export type SkillMarkdownValidator = (
  raw: string,
  folderName?: string
) => SkillValidationHookResult;

export interface ArtifactPostCheckRequest {
  path: string;
  workspaceRoot?: string;
  sessionId?: string;
  agentId?: string;
  toolName?: string;
  checks?: ArtifactCheckName[];
  expectedSha256?: string;
  maxBytes?: number;
  mustContain?: string[];
  mustNotContain?: string[];
  jsonSchema?: { required?: string[]; type?: string };
  citationRequired?: boolean;
  regulatoryMode?: boolean;
  skillValidator?: SkillMarkdownValidator;
  audit?: boolean;
}

export interface PostCheckItem {
  name: string;
  passed: boolean;
  reason?: string;
}

export interface ArtifactPostCheckResult {
  ok: boolean;
  status: "POST_CHECK_PASS" | "POST_CHECK_FAIL";
  path: string;
  artifactSha256?: string;
  failureClass?: FailureClass;
  checks: PostCheckItem[];
  summary: string;
}

const CITATION_MARKER = /\[SRC-\d{3,}\]/;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function sha256Bytes(value: Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

function defaultChecks(relPath: string, request: ArtifactPostCheckRequest): ArtifactCheckName[] {
  if (request.checks && request.checks.length > 0) {
    const checks = [...request.checks];
    if (!checks.includes("exists")) checks.unshift("exists");
    if (!checks.includes("sha256")) checks.push("sha256");
    return checks;
  }
  const checks: ArtifactCheckName[] = ["exists", "nonEmpty", "sha256"];
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".json")) checks.push("jsonSchema");
  if (path.basename(relPath) === "SKILL.md") checks.push("skillValidation");
  if (request.citationRequired === true || (request.regulatoryMode === true && lower.endsWith(".md"))) {
    checks.push("citationCheck");
  }
  if (request.expectedSha256) checks.push("expectedSha256");
  if (typeof request.maxBytes === "number") checks.push("maxBytes");
  if (request.mustContain && request.mustContain.length > 0) checks.push("mustContain");
  if (request.mustNotContain && request.mustNotContain.length > 0) checks.push("mustNotContain");
  return checks;
}

function folderNameForSkill(relPath: string): string | undefined {
  const parts = relPath.replaceAll("\\", "/").split("/").filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1] === "SKILL.md") {
    return parts[parts.length - 2];
  }
  return undefined;
}

function failItem(name: string, reason: string): PostCheckItem {
  return { name, passed: false, reason };
}

function passItem(name: string): PostCheckItem {
  return { name, passed: true };
}

function classifyPostCheckFailure(
  checks: PostCheckItem[],
  unread: boolean
): FailureClass {
  const reasons = checks
    .filter((item) => !item.passed)
    .map((item) => item.reason ?? item.name);
  return classifyFailure({
    status: "POST_CHECK_FAIL",
    unreadOutput: unread,
    postCheckFailed: true,
    reasons,
    reason: reasons.join("; "),
  });
}

function recordAudit(
  policy: PolicyEngine,
  request: ArtifactPostCheckRequest,
  result: ArtifactPostCheckResult
): void {
  if (request.audit === false) return;
  const reason = result.ok
    ? `${result.summary} path=${result.path}${
        result.artifactSha256 ? ` artifactSha256=${result.artifactSha256}` : ""
      }`
    : formatFailureTelemetry(result.summary, result.failureClass ?? "unread_output", {
        path: result.path,
        artifactSha256: result.artifactSha256,
      });
  policy.getAuditLog().append({
    sessionId: request.sessionId ?? "verify",
    agentId: request.agentId ?? "verifier",
    toolName: request.toolName ?? "post_check",
    hookId: "verify",
    outcome: result.ok ? "allow" : "block",
    code: result.status,
    reason,
    evidenceSha256: result.artifactSha256,
  });
}

export function isArtifactPostCheckRequest(
  value: unknown
): value is ArtifactPostCheckRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.path === "string" && !("argsSha256" in record);
}

/**
 * Re-open a written workspace artifact from disk and run deterministic checks.
 * In-memory write intent is never treated as proof that the artifact exists.
 */
export async function runArtifactPostCheck(
  request: ArtifactPostCheckRequest,
  options: {
    policy: PolicyEngine;
    workspaceRoot?: string;
    skillValidator?: SkillMarkdownValidator;
  }
): Promise<ArtifactPostCheckResult> {
  const relPath = request.path;
  const workspaceRoot = request.workspaceRoot ?? options.workspaceRoot;
  const checks: PostCheckItem[] = [];

  const finish = (
    ok: boolean,
    summary: string,
    artifactSha256: string | undefined,
    failureClass?: FailureClass
  ): ArtifactPostCheckResult => {
    const result: ArtifactPostCheckResult = {
      ok,
      status: ok ? "POST_CHECK_PASS" : "POST_CHECK_FAIL",
      path: relPath,
      artifactSha256,
      failureClass: ok ? undefined : failureClass,
      checks,
      summary,
    };
    recordAudit(options.policy, request, result);
    return result;
  };

  if (!workspaceRoot) {
    checks.push(failItem("exists", "Workspace root is required to re-open artifacts."));
    return finish(false, "Artifact post-check failed closed: workspace root missing.", undefined, "unread_output");
  }
  if (!relPath || relPath.includes("\0") || path.isAbsolute(relPath)) {
    checks.push(failItem("exists", "Artifact path must be a workspace-relative path."));
    return finish(false, "Artifact path must be workspace-relative.", undefined, "bad_input");
  }
  if (isProtectedControlPath(relPath)) {
    checks.push(failItem("exists", `Access to protected control path '${relPath}' is blocked.`));
    return finish(
      false,
      `Access to protected control path '${relPath}' is blocked.`,
      undefined,
      "permission_denied"
    );
  }

  let rootReal: string;
  try {
    rootReal = fs.realpathSync(path.resolve(workspaceRoot));
  } catch {
    checks.push(failItem("exists", "Workspace root could not be resolved."));
    return finish(false, "Workspace root could not be resolved.", undefined, "unread_output");
  }

  const candidate = path.resolve(rootReal, relPath);
  if (!isWithinRoot(rootReal, candidate)) {
    checks.push(failItem("exists", "Artifact path resolves outside the workspace."));
    return finish(false, "Artifact path resolves outside the workspace.", undefined, "permission_denied");
  }

  const requested = defaultChecks(relPath, request);
  let bytes: Buffer | undefined;
  let text = "";
  let artifactSha256: string | undefined;
  let unread = false;

  if (requested.includes("exists") || requested.includes("nonEmpty") || requested.includes("sha256")) {
    try {
      const stats = fs.lstatSync(candidate);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        checks.push(failItem("exists", "Artifact is missing or is not a regular file."));
        unread = true;
      } else {
        const real = fs.realpathSync(candidate);
        if (!isWithinRoot(rootReal, real)) {
          checks.push(failItem("exists", "Artifact path resolves outside the workspace."));
          return finish(
            false,
            "Artifact path resolves outside the workspace.",
            undefined,
            "permission_denied"
          );
        }
        bytes = fs.readFileSync(real);
        text = bytes.toString("utf8");
        checks.push(passItem("exists"));
      }
    } catch (err: unknown) {
      const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
      checks.push(
        failItem(
          "exists",
          missing ? "Written artifact was not re-read from disk." : "Artifact could not be re-opened."
        )
      );
      unread = true;
    }
  }

  if (!bytes) {
    const failureClass = classifyPostCheckFailure(checks, true);
    return finish(
      false,
      checks.find((item) => !item.passed)?.reason ?? "Written artifact was not re-read from disk.",
      undefined,
      failureClass
    );
  }

  if (requested.includes("nonEmpty")) {
    if (bytes.byteLength === 0) {
      checks.push(failItem("nonEmpty", "Artifact is empty after write."));
      unread = true;
    } else {
      checks.push(passItem("nonEmpty"));
    }
  }

  if (requested.includes("sha256") || requested.includes("expectedSha256")) {
    artifactSha256 = sha256Bytes(bytes);
    checks.push(passItem("sha256"));
  }

  if (requested.includes("maxBytes")) {
    const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;
    if (bytes.byteLength > maxBytes) {
      checks.push(failItem("maxBytes", `Artifact exceeds maxBytes (${maxBytes}).`));
    } else {
      checks.push(passItem("maxBytes"));
    }
  }

  if (requested.includes("expectedSha256")) {
    if (!request.expectedSha256 || request.expectedSha256 !== artifactSha256) {
      checks.push(failItem("expectedSha256", "Artifact SHA-256 hash mismatch."));
      unread = true;
    } else {
      checks.push(passItem("expectedSha256"));
    }
  }

  if (requested.includes("mustContain")) {
    const missing = (request.mustContain ?? []).filter((needle) => !text.includes(needle));
    if (missing.length > 0) {
      checks.push(failItem("mustContain", "Artifact is missing required content."));
    } else {
      checks.push(passItem("mustContain"));
    }
  }

  if (requested.includes("mustNotContain")) {
    const found = (request.mustNotContain ?? []).filter((needle) => text.includes(needle));
    if (found.length > 0) {
      checks.push(failItem("mustNotContain", "Artifact contains forbidden content."));
    } else {
      checks.push(passItem("mustNotContain"));
    }
  }

  if (requested.includes("jsonSchema")) {
    try {
      const parsed: unknown = JSON.parse(text);
      const schema = request.jsonSchema;
      if (schema?.type === "object" && (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))) {
        checks.push(failItem("jsonSchema", "JSON schema validation failed: expected an object."));
      } else if (schema?.required && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const missing = schema.required.filter((key) => !(key in record));
        if (missing.length > 0) {
          checks.push(
            failItem("jsonSchema", `JSON schema validation failed: missing ${missing.join(", ")}.`)
          );
        } else {
          checks.push(passItem("jsonSchema"));
        }
      } else {
        checks.push(passItem("jsonSchema"));
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "JSON parse failed";
      checks.push(failItem("jsonSchema", `JSON parse failed: ${message}`));
    }
  }

  if (requested.includes("skillValidation")) {
    const validator = request.skillValidator ?? options.skillValidator;
    if (validator) {
      const validated = validator(text, folderNameForSkill(relPath));
      if (!validated.ok) {
        checks.push(
          failItem(
            "skillValidation",
            validated.errors?.[0] ?? "SKILL.md validation failed."
          )
        );
      } else {
        checks.push(passItem("skillValidation"));
      }
    } else if (!/^---\r?\n[\s\S]*?\r?\n---/.test(text) || !/\bname:\s*\S+/.test(text)) {
      checks.push(failItem("skillValidation", "SKILL.md is missing required frontmatter."));
    } else {
      checks.push(passItem("skillValidation"));
    }
  }

  if (requested.includes("citationCheck")) {
    if (!CITATION_MARKER.test(text)) {
      checks.push(failItem("citationCheck", "Cited references are missing or empty."));
    } else {
      checks.push(passItem("citationCheck"));
    }
  }

  const failed = checks.filter((item) => !item.passed);
  if (failed.length === 0) {
    return finish(true, "Artifact post-check passed.", artifactSha256);
  }
  const failureClass = classifyPostCheckFailure(checks, unread);
  return finish(
    false,
    failed.map((item) => item.reason ?? item.name).join("; "),
    artifactSha256,
    failureClass
  );
}
