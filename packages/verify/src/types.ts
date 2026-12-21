import type { CapabilityKey, PolicyEngine } from "@vanta-prime/policy";
import type { SkillMarkdownValidator } from "./artifactPostCheck.js";

export interface Proposal {
  id: string;
  sessionId: string;
  origin: string;
  toolName: string;
  args: Record<string, unknown>;
  argsSha256: string;
  parentProposalId?: string;
  createdAt: string;
}

export interface VerificationCheck {
  name: string;
  passed: boolean;
  reason?: string;
}

export interface VerificationVerdict {
  proposalId: string;
  status: "pass" | "fail";
  reasons: string[];
  checks: VerificationCheck[];
  judgeUsed?: boolean;
  evidenceSha256: string;
  createdAt: string;
}

export interface PostCheckResult {
  proposalId: string;
  passed: boolean;
  reason?: string;
  observedSha256?: string;
  evidenceSha256: string;
}

export interface PropertyCheckResult {
  passed: boolean;
  reason?: string;
  name?: string;
}

export interface ToolVerificationContext {
  sessionId: string;
  agentId: string;
  origin: string;
  workspaceRoot?: string;
  networkAllowlist?: readonly string[];
  regulatoryMode?: boolean;
  backend?: "local" | "docker" | "ssh";
  requiredCapability?: CapabilityKey;
  requiredCapabilities?: CapabilityKey[];
  signal?: AbortSignal;
  /** True when a human already approved this call. */
  approvalSatisfied?: boolean;
}

export type ToolVerifyFn = (
  args: Record<string, unknown>,
  ctx: ToolVerificationContext
) => Promise<PropertyCheckResult> | PropertyCheckResult;

export type ToolPostVerifyFn = (
  args: Record<string, unknown>,
  result: unknown,
  ctx: ToolVerificationContext
) => Promise<PropertyCheckResult> | PropertyCheckResult;

export interface VerifiableTool {
  name: string;
  description?: string;
  requiredCapability?: CapabilityKey;
  requiredCapabilities?: CapabilityKey[];
  verify?: ToolVerifyFn;
  postVerify?: ToolPostVerifyFn;
}

export interface ModelJudgeInput {
  proposal: Proposal;
  toolName: string;
  checks: VerificationCheck[];
}

export interface ModelJudgeResult {
  veto: boolean;
  reasons: string[];
}

export interface ModelJudge {
  judge(input: ModelJudgeInput, signal?: AbortSignal): Promise<ModelJudgeResult>;
}

export interface VerifierOptions {
  policy: PolicyEngine;
  workspaceRoot?: string;
  timeoutMs?: number;
  judge?: ModelJudge;
  propertyChecks?: PropertyCheckRegistry;
  /** Optional SKILL.md validator hook. Avoids a circular dependency on @vanta-prime/skills. */
  skillValidator?: SkillMarkdownValidator;
}

export type RegisteredPropertyCheck = (
  proposal: Proposal,
  tool: VerifiableTool,
  ctx: ToolVerificationContext
) => Promise<PropertyCheckResult> | PropertyCheckResult;

export interface PropertyCheckRegistry {
  register(name: string, check: RegisteredPropertyCheck): void;
  list(): Array<{ name: string; check: RegisteredPropertyCheck }>;
}

export type EvidenceKind = "proposal" | "verdict" | "post-check";

/** Content-addressed verifier digest record written by `writeEvidenceRecord`. */
export interface VerifierEvidenceRecord<T = unknown> {
  kind: EvidenceKind;
  payload: T;
}
