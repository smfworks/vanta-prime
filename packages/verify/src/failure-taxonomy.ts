export type FailureClass =
  | "bad_input"
  | "timeout"
  | "missing_capability"
  | "permission_denied"
  | "unread_output";

export type FallbackAction =
  | "stop_and_surface"
  | "validate_and_retry_once"
  | "tighten_scope_and_retry_once"
  | "reopen_and_verify_once";

export interface FallbackDirective {
  failureClass: FailureClass;
  retryable: boolean;
  maxFallbacks: number;
  action: FallbackAction;
  stopCondition: string;
  mayWidenCapability: false;
}

export interface ClassifyFailureInput {
  code?: string;
  reason?: string;
  message?: string;
  name?: string;
  status?: string;
  exitCode?: number;
  timedOut?: boolean;
  unreadOutput?: boolean;
  postCheckFailed?: boolean;
  reasons?: readonly string[];
  error?: unknown;
  toolName?: string;
}

export interface FallbackAttemptKey {
  toolName: string;
  targetKey: string;
  failureClass: FailureClass;
}

export interface FallbackDecision {
  allowed: boolean;
  attempts: number;
  directive: FallbackDirective;
  stopCondition: string;
}

const PERMISSION_CODES = new Set([
  "CAPABILITY_DISABLED",
  "APPROVAL_DENIED",
  "APPROVAL_REQUIRED",
  "POLICY_DENIED",
  "POLICY_BLOCKED",
  "INTEGRITY_LOCKDOWN",
  "PATH_TRAVERSAL_BLOCKED",
  "SENSITIVE_FILE_BLOCKED",
  "PROTECTED_PATH",
  "SKILL_TOOL_NOT_ALLOWED",
  "HOOK_EXCEPTION_FAIL_CLOSED",
  "HOOK_TIMEOUT_FAIL_CLOSED",
  "DOMAIN_NOT_ALLOWLISTED",
  "NETWORK_ALLOWLIST_REQUIRED",
  "DESTRUCTIVE_COMMAND_BLOCKED",
  "PRIVATE_NETWORK_BLOCKED",
  "URL_CREDENTIALS_BLOCKED",
  "UNSUPPORTED_URL_SCHEME",
  "SELF_MODIFY_UNVERIFIED",
]);

const MISSING_CAPABILITY_CODES = new Set([
  "UNKNOWN_TOOL",
  "UNDECLARED_CAPABILITY",
  "PLUGIN_PERMISSION_UNDECLARED",
  "MISSING_CAPABILITY",
]);

const TIMEOUT_CODES = new Set([
  "TIMEOUT",
  "TIMED_OUT",
  "DEADLINE_EXCEEDED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ERR_SOCKET_CONNECTION_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "PLUGIN_HOST_TIMEOUT",
  "ABORT_ERR",
]);

const TIMEOUT_ERROR_NAMES = new Set([
  "aborterror",
  "timeouterror",
  "verificationtimeouterror",
]);

const TIMEOUT_STATUSES = new Set(["TIMEOUT", "TIMED_OUT", "DEADLINE", "DEADLINE_EXCEEDED"]);

const MAX_CAUSE_DEPTH = 5;

const DIRECTIVES: Record<FailureClass, FallbackDirective> = {
  permission_denied: {
    failureClass: "permission_denied",
    retryable: false,
    maxFallbacks: 0,
    action: "stop_and_surface",
    stopCondition:
      "Stop immediately. Do not retry, repair, or widen capability after a policy, approval, lockdown, or protected-path denial.",
    mayWidenCapability: false,
  },
  missing_capability: {
    failureClass: "missing_capability",
    retryable: false,
    maxFallbacks: 0,
    action: "stop_and_surface",
    stopCondition:
      "Stop immediately. Do not retry or invent a capability after an unknown tool or undeclared permission.",
    mayWidenCapability: false,
  },
  timeout: {
    failureClass: "timeout",
    retryable: true,
    maxFallbacks: 1,
    action: "tighten_scope_and_retry_once",
    stopCondition:
      "Stop after one tightened retry. Do not extend the deadline again or widen capability.",
    mayWidenCapability: false,
  },
  unread_output: {
    failureClass: "unread_output",
    retryable: true,
    maxFallbacks: 1,
    action: "reopen_and_verify_once",
    stopCondition:
      "Stop after one re-open and verify of the written artifact. Do not trust in-memory intent.",
    mayWidenCapability: false,
  },
  bad_input: {
    failureClass: "bad_input",
    retryable: true,
    maxFallbacks: 1,
    action: "validate_and_retry_once",
    stopCondition:
      "Stop after one validated retry of corrected arguments. Do not widen capability.",
    mayWidenCapability: false,
  },
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function collectHaystack(input: ClassifyFailureInput): string {
  const parts = [
    input.code,
    input.reason,
    input.message,
    input.name,
    input.status,
    input.toolName,
    ...(input.reasons ?? []),
  ];
  if (input.error instanceof Error) {
    parts.push(input.error.name, input.error.message);
  } else if (typeof input.error === "string") {
    parts.push(input.error);
  } else {
    const record = asRecord(input.error);
    if (record) {
      parts.push(
        textOf(record.code),
        textOf(record.reason),
        textOf(record.message),
        textOf(record.name)
      );
    }
  }
  return parts
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" \n ")
    .toLowerCase();
}

function normalizeInput(input: ClassifyFailureInput | unknown): ClassifyFailureInput {
  if (typeof input === "string") {
    return { message: input };
  }
  if (input instanceof Error) {
    return {
      name: input.name,
      message: input.message,
      error: input,
    };
  }
  const record = asRecord(input);
  if (!record) return {};
  const reasons = Array.isArray(record.reasons)
    ? record.reasons.filter((item): item is string => typeof item === "string")
    : undefined;
  return {
    code: typeof record.code === "string" ? record.code : undefined,
    reason: typeof record.reason === "string" ? record.reason : undefined,
    message: typeof record.message === "string" ? record.message : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
    status: typeof record.status === "string" ? record.status : undefined,
    exitCode: typeof record.exitCode === "number" ? record.exitCode : undefined,
    timedOut: record.timedOut === true || record.timed_out === true,
    unreadOutput: record.unreadOutput === true,
    postCheckFailed: record.postCheckFailed === true,
    reasons,
    error: record.error,
    toolName: typeof record.toolName === "string" ? record.toolName : undefined,
  };
}

function codeOf(input: ClassifyFailureInput): string {
  return (input.code ?? "").toUpperCase();
}

function isPermissionDenied(input: ClassifyFailureInput, haystack: string): boolean {
  const code = codeOf(input);
  if (PERMISSION_CODES.has(code)) return true;
  return (
    haystack.includes("permission_denied") ||
    haystack.includes("approval denied") ||
    haystack.includes("approval_denied") ||
    haystack.includes("operator denied") ||
    haystack.includes("integrity lockdown") ||
    haystack.includes("integrity_lockdown") ||
    haystack.includes("protected control path") ||
    haystack.includes("policy re-check blocked") ||
    haystack.includes("policy deny") ||
    haystack.includes("blocked by policy") ||
    (haystack.includes("capability '") && haystack.includes("is off"))
  );
}

function isMissingCapability(input: ClassifyFailureInput, haystack: string): boolean {
  const code = codeOf(input);
  if (MISSING_CAPABILITY_CODES.has(code)) return true;
  return (
    haystack.includes("unknown tool") ||
    haystack.includes("undeclared capability") ||
    haystack.includes("plugin permission undeclared") ||
    haystack.includes("required capability is undeclared") ||
    haystack.includes("missing_capability")
  );
}

function hasTimeoutSignal(signal: {
  code?: unknown;
  name?: unknown;
  status?: unknown;
  exitCode?: unknown;
  timedOut?: unknown;
  timed_out?: unknown;
}): boolean {
  if (signal.exitCode === 124) return true;
  if (signal.timedOut === true || signal.timed_out === true) return true;
  if (typeof signal.name === "string" && TIMEOUT_ERROR_NAMES.has(signal.name.toLowerCase())) {
    return true;
  }
  if (typeof signal.code === "string" && TIMEOUT_CODES.has(signal.code.toUpperCase())) {
    return true;
  }
  return typeof signal.status === "string" && TIMEOUT_STATUSES.has(signal.status.toUpperCase());
}

/**
 * Timeouts come only from structured signals: error codes, error names,
 * exit codes, and flags. Free text often embeds caller-chosen filenames and
 * is never inspected here.
 */
function isTimeout(input: ClassifyFailureInput): boolean {
  if (hasTimeoutSignal(input)) return true;
  let current = asRecord(input.error);
  for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth++) {
    if (hasTimeoutSignal(current)) return true;
    current = asRecord(current.cause);
  }
  return false;
}

function isUnreadOutput(input: ClassifyFailureInput, haystack: string): boolean {
  if (input.unreadOutput === true) return true;
  if (
    haystack.includes("not re-read") ||
    haystack.includes("unread_output") ||
    haystack.includes("artifact missing") ||
    haystack.includes("hash mismatch") ||
    haystack.includes("sha-256 mismatch") ||
    haystack.includes("sha256 mismatch")
  ) {
    return true;
  }
  if (input.status === "POST_CHECK_FAIL" || input.postCheckFailed === true) {
    if (
      haystack.includes("json") ||
      haystack.includes("skill.md") ||
      haystack.includes("frontmatter") ||
      haystack.includes("citation") ||
      haystack.includes("must contain") ||
      haystack.includes("schema")
    ) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Deterministically maps tool, policy, verifier, and timeout failures onto one
 * of the five Slice R.1 failure classes. Policy and capability denials always
 * win over retryable classes.
 */
export function classifyFailure(input: ClassifyFailureInput | unknown): FailureClass {
  const normalized = normalizeInput(input);
  const haystack = collectHaystack(normalized);

  if (isPermissionDenied(normalized, haystack)) return "permission_denied";
  if (isMissingCapability(normalized, haystack)) return "missing_capability";
  if (isTimeout(normalized)) return "timeout";
  if (isUnreadOutput(normalized, haystack)) return "unread_output";
  return "bad_input";
}

export function fallbackDirective(failureClass: FailureClass): FallbackDirective {
  const directive = DIRECTIVES[failureClass];
  switch (failureClass) {
    case "permission_denied":
    case "missing_capability":
    case "timeout":
    case "unread_output":
    case "bad_input":
      return { ...directive, mayWidenCapability: false };
    default: {
      const exhaustive: never = failureClass;
      throw new Error(`Unhandled failure class: ${String(exhaustive)}`);
    }
  }
}

export function isNonWideningFailure(failureClass: FailureClass): boolean {
  return failureClass === "permission_denied" || failureClass === "missing_capability";
}

export function formatFailureTelemetry(
  reason: string,
  failureClass: FailureClass,
  extra?: { artifactSha256?: string; path?: string }
): string {
  const directive = fallbackDirective(failureClass);
  const parts = [
    reason,
    `failureClass=${failureClass}`,
    `retryable=${directive.retryable}`,
    `maxFallbacks=${directive.maxFallbacks}`,
    `mayWidenCapability=false`,
    `action=${directive.action}`,
  ];
  if (extra?.path) parts.push(`path=${extra.path}`);
  if (extra?.artifactSha256) parts.push(`artifactSha256=${extra.artifactSha256}`);
  return parts.join(" ");
}

function trackerKey(input: FallbackAttemptKey): string {
  return `${input.toolName}\0${input.targetKey}\0${input.failureClass}`;
}

/**
 * Per-session tracker that enforces the bounded fallback policy. Denials with
 * retryable=false or maxFallbacks=0 never consume a retry slot.
 */
export class FallbackTracker {
  private readonly attempts = new Map<string, number>();

  constructor(readonly sessionId: string) {}

  peek(input: FallbackAttemptKey): FallbackDecision {
    const directive = fallbackDirective(input.failureClass);
    const used = this.attempts.get(trackerKey(input)) ?? 0;
    const allowed =
      directive.retryable &&
      directive.maxFallbacks > 0 &&
      used < directive.maxFallbacks &&
      directive.mayWidenCapability === false;
    return {
      allowed,
      attempts: used,
      directive,
      stopCondition: directive.stopCondition,
    };
  }

  consume(input: FallbackAttemptKey): FallbackDecision {
    const current = this.peek(input);
    if (!current.allowed) {
      return current;
    }
    const next = current.attempts + 1;
    this.attempts.set(trackerKey(input), next);
    return {
      allowed: true,
      attempts: next,
      directive: current.directive,
      stopCondition: current.stopCondition,
    };
  }
}
