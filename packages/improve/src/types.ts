import type { FailureClass } from "@vanta-prime/verify";

export type LessonScope = "skill" | "memory" | "prompt" | "workflow";

export type LessonStatus = "active" | "archived" | "superseded";

export interface LessonEvidenceRef {
  evidenceId: string;
  evidenceSha256: string;
  auditHash?: string;
}

export interface LessonRecord {
  lessonId: string;
  contentSha256: string;
  scope: LessonScope;
  failureClass: FailureClass;
  title: string;
  pattern: string;
  guidance: string;
  targetRef?: string;
  evidenceRefs: LessonEvidenceRef[];
  status: LessonStatus;
  suggestOnly: true;
  createdAt: string;
  updatedAt: string;
}

export interface LessonRecordInput {
  scope: LessonScope;
  failureClass: FailureClass;
  title: string;
  pattern: string;
  guidance: string;
  targetRef?: string;
  evidenceRefs: LessonEvidenceRef[];
}

export interface LessonListFilter {
  scope?: LessonScope;
  failureClass?: FailureClass;
  status?: LessonStatus;
  limit?: number;
}

export const LESSON_SCOPES: readonly LessonScope[] = [
  "skill",
  "memory",
  "prompt",
  "workflow",
];

export const LESSON_STATUSES: readonly LessonStatus[] = [
  "active",
  "archived",
  "superseded",
];

export const FAILURE_CLASSES: readonly FailureClass[] = [
  "bad_input",
  "timeout",
  "missing_capability",
  "permission_denied",
  "unread_output",
];

export const LESSON_TITLE_MAX = 160;
export const LESSON_PATTERN_MAX = 500;
export const LESSON_GUIDANCE_MAX = 1000;
export const LESSON_TARGET_REF_MAX = 160;

export const THIN_EVIDENCE = "THIN_EVIDENCE" as const;
export const PROTECTED_TARGET = "PROTECTED_TARGET" as const;
export const INVALID_LESSON = "INVALID_LESSON" as const;
export const LESSON_NOT_FOUND = "LESSON_NOT_FOUND" as const;
export const LESSON_WRITE_BLOCKED = "LESSON_WRITE_BLOCKED" as const;

export const UNTRUSTED_LESSON_OPEN = "<<<UNTRUSTED_LESSON_ADVISORY";
export const UNTRUSTED_LESSON_CLOSE = "<<<END_UNTRUSTED_LESSON_ADVISORY>>>";
