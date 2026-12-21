import type { PolicyEngine, ToolCallContext } from "@vanta-prime/policy";
import {
  isArtifactPostCheckRequest,
  runArtifactPostCheck,
  type ArtifactPostCheckRequest,
  type ArtifactPostCheckResult,
  type SkillMarkdownValidator,
} from "./artifactPostCheck.js";
import { writeEvidenceRecord } from "./evidence.js";
import { MapPropertyCheckRegistry } from "./registry.js";
import { withVerificationTimeout } from "./timeout.js";
import type {
  ModelJudge,
  PostCheckResult,
  PropertyCheckRegistry,
  PropertyCheckResult,
  Proposal,
  ToolVerificationContext,
  VerifiableTool,
  VerificationCheck,
  VerificationVerdict,
  VerifierOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 5_000;

function failVerdict(
  proposal: Proposal,
  checks: VerificationCheck[],
  reasons: string[],
  evidenceSha256: string,
  judgeUsed?: boolean
): VerificationVerdict {
  return {
    proposalId: proposal.id,
    status: "fail",
    reasons,
    checks,
    judgeUsed,
    evidenceSha256,
    createdAt: new Date().toISOString(),
  };
}

function errorReason(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/**
 * Independent verification gate. It never treats model-controlled text as
 * instructions: only proposal arguments, tool metadata, and declared checks.
 */
export class Verifier {
  private readonly policy: PolicyEngine;
  private readonly workspaceRoot?: string;
  private readonly timeoutMs: number;
  private readonly judge?: ModelJudge;
  private readonly propertyChecks: PropertyCheckRegistry;
  private readonly skillValidator?: SkillMarkdownValidator;

  constructor(options: VerifierOptions) {
    this.policy = options.policy;
    this.workspaceRoot = options.workspaceRoot;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.judge = options.judge;
    this.propertyChecks = options.propertyChecks ?? new MapPropertyCheckRegistry();
    this.skillValidator = options.skillValidator;
  }

  getPropertyChecks(): PropertyCheckRegistry {
    return this.propertyChecks;
  }

  persistProposal(proposal: Proposal): string {
    return writeEvidenceRecord("proposal", proposal, this.workspaceRoot).sha256;
  }

  async verify(
    proposal: Proposal,
    tool: VerifiableTool,
    ctx: ToolVerificationContext
  ): Promise<VerificationVerdict> {
    const checks: VerificationCheck[] = [];
    const reasons: string[] = [];

    try {
      const policyCheck = await this.runPolicyRecheck(proposal, tool, ctx);
      checks.push(policyCheck);
      if (!policyCheck.passed) {
        reasons.push(policyCheck.reason ?? "Policy re-check failed.");
        return this.finishVerdict(proposal, "fail", checks, reasons, false);
      }

      const propertyChecks = await this.runPropertyChecks(proposal, tool, ctx);
      checks.push(...propertyChecks);
      for (const check of propertyChecks) {
        if (!check.passed) {
          reasons.push(check.reason ?? `${check.name} failed.`);
        }
      }
      if (reasons.length > 0) {
        return this.finishVerdict(proposal, "fail", checks, reasons, false);
      }

      if (!this.judge) {
        return this.finishVerdict(proposal, "pass", checks, [], false);
      }

      const judgeCheck = await this.runJudge(proposal, checks, ctx.signal);
      checks.push(judgeCheck);
      if (!judgeCheck.passed) {
        reasons.push(judgeCheck.reason ?? "Model judge vetoed the proposal.");
        return this.finishVerdict(proposal, "fail", checks, reasons, true);
      }
      return this.finishVerdict(proposal, "pass", checks, [], true);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      const reason = errorReason(err, "Verification failed closed.");
      checks.push({
        name: "fail-closed",
        passed: false,
        reason,
      });
      return this.finishVerdict(proposal, "fail", checks, [reason], Boolean(this.judge));
    }
  }

  async postCheck(request: ArtifactPostCheckRequest): Promise<ArtifactPostCheckResult>;
  async postCheck(
    proposal: Proposal,
    tool: VerifiableTool,
    result: unknown,
    ctx: ToolVerificationContext
  ): Promise<PostCheckResult>;
  async postCheck(
    proposalOrRequest: Proposal | ArtifactPostCheckRequest,
    tool?: VerifiableTool,
    result?: unknown,
    ctx?: ToolVerificationContext
  ): Promise<PostCheckResult | ArtifactPostCheckResult> {
    if (isArtifactPostCheckRequest(proposalOrRequest) && tool === undefined) {
      return runArtifactPostCheck(proposalOrRequest, {
        policy: this.policy,
        workspaceRoot: this.workspaceRoot,
        skillValidator: this.skillValidator,
      });
    }
    if (!tool || !ctx || !("argsSha256" in proposalOrRequest)) {
      throw new Error("Tool post-check requires a proposal, tool, result, and context.");
    }
    const proposal = proposalOrRequest;
    try {
      if (!tool.postVerify) {
        return this.finishPostCheck(proposal, true, undefined, result);
      }
      const check = await withVerificationTimeout(
        Promise.resolve(tool.postVerify(proposal.args, result, ctx)),
        this.timeoutMs,
        `postVerify:${tool.name}`,
        ctx.signal
      );
      if (!check || typeof check.passed !== "boolean") {
        return this.finishPostCheck(
          proposal,
          false,
          "Post-check returned an invalid result.",
          result
        );
      }
      return this.finishPostCheck(
        proposal,
        check.passed,
        check.passed ? undefined : check.reason ?? "Post-check failed.",
        result
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      return this.finishPostCheck(
        proposal,
        false,
        errorReason(err, "Post-check failed closed."),
        result
      );
    }
  }

  private async runPolicyRecheck(
    proposal: Proposal,
    tool: VerifiableTool,
    ctx: ToolVerificationContext
  ): Promise<VerificationCheck> {
    const policyCtx: ToolCallContext = {
      agentId: ctx.agentId,
      sessionId: ctx.sessionId,
      toolName: proposal.toolName,
      requiredCapability: tool.requiredCapability ?? ctx.requiredCapability,
      requiredCapabilities: tool.requiredCapabilities ?? ctx.requiredCapabilities,
      args: proposal.args,
      backend: ctx.backend ?? "local",
      regulatoryMode: ctx.regulatoryMode ?? false,
    };

    const verdict = await withVerificationTimeout(
      this.policy.evaluate(policyCtx, {
        approvalSatisfied: ctx.approvalSatisfied === true,
      }),
      this.timeoutMs,
      "policy-recheck",
      ctx.signal
    );

    if (verdict.action === "block") {
      return {
        name: "policy-recheck",
        passed: false,
        reason:
          verdict.blockedBy?.reason ??
          "Policy re-check blocked the proposal.",
      };
    }
    if (verdict.action === "require_approval" && ctx.approvalSatisfied !== true) {
      return {
        name: "policy-recheck",
        passed: false,
        reason: verdict.approval?.summary ?? "Policy re-check requires approval.",
      };
    }
    return { name: "policy-recheck", passed: true };
  }

  private async runPropertyChecks(
    proposal: Proposal,
    tool: VerifiableTool,
    ctx: ToolVerificationContext
  ): Promise<VerificationCheck[]> {
    const checks: VerificationCheck[] = [];

    if (tool.verify) {
      checks.push(
        await this.runNamedCheck(
          `tool:${tool.name}`,
          () => tool.verify!(proposal.args, ctx),
          ctx.signal
        )
      );
    }

    for (const registered of this.propertyChecks.list()) {
      checks.push(
        await this.runNamedCheck(
          registered.name,
          () => registered.check(proposal, tool, ctx),
          ctx.signal
        )
      );
    }

    return checks;
  }

  private async runNamedCheck(
    name: string,
    run: () => Promise<PropertyCheckResult> | PropertyCheckResult,
    signal?: AbortSignal
  ): Promise<VerificationCheck> {
    const result = await withVerificationTimeout(
      Promise.resolve().then(run),
      this.timeoutMs,
      name,
      signal
    );
    if (!result || typeof result.passed !== "boolean") {
      return {
        name,
        passed: false,
        reason: `${name} returned an invalid result.`,
      };
    }
    return {
      name: result.name ?? name,
      passed: result.passed,
      reason: result.passed ? undefined : result.reason ?? `${name} failed.`,
    };
  }

  private async runJudge(
    proposal: Proposal,
    checks: VerificationCheck[],
    signal?: AbortSignal
  ): Promise<VerificationCheck> {
    const judge = this.judge;
    if (!judge) {
      return { name: "model-judge", passed: true };
    }
    const result = await withVerificationTimeout(
      judge.judge(
        {
          proposal,
          toolName: proposal.toolName,
          checks,
        },
        signal
      ),
      this.timeoutMs,
      "model-judge",
      signal
    );
    if (result.veto) {
      return {
        name: "model-judge",
        passed: false,
        reason:
          result.reasons[0] ??
          "Model judge vetoed the proposal.",
      };
    }
    return { name: "model-judge", passed: true };
  }

  private finishVerdict(
    proposal: Proposal,
    status: "pass" | "fail",
    checks: VerificationCheck[],
    reasons: string[],
    judgeUsed: boolean
  ): VerificationVerdict {
    const createdAt = new Date().toISOString();
    const draft = {
      proposalId: proposal.id,
      status,
      reasons,
      checks,
      judgeUsed,
      createdAt,
    };
    const evidence = writeEvidenceRecord("verdict", draft, this.workspaceRoot);
    return { ...draft, evidenceSha256: evidence.sha256 };
  }

  private finishPostCheck(
    proposal: Proposal,
    passed: boolean,
    reason: string | undefined,
    result: unknown
  ): PostCheckResult {
    const observedSha256 =
      typeof result === "string"
        ? writeEvidenceRecord("post-check", { observed: result }, undefined).sha256
        : writeEvidenceRecord("post-check", { observed: result ?? null }, undefined)
            .sha256;
    const draft = {
      proposalId: proposal.id,
      passed,
      reason,
      observedSha256,
    };
    const evidence = writeEvidenceRecord("post-check", draft, this.workspaceRoot);
    return { ...draft, evidenceSha256: evidence.sha256 };
  }
}
