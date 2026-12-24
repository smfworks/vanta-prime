import { randomUUID } from "node:crypto";
import type { WorkflowScope } from "./workflowBindings.js";
import {
  type AuditLog,
  type CapabilityKey,
  type PolicyEngine,
} from "@vanta-prime/policy";
import { Verifier, createProposal, type SnapshotStore } from "@vanta-prime/verify";
import type { VcsService } from "@vanta-prime/vcs";
import { sha256Canonical, newWorkflowRunId } from "./canonical.js";
import { discoverWorkflows, readWorkflowFile } from "./discover.js";
import { defaultHandlers, type WorkflowStepHandler } from "./handlers.js";
import { validateAgainstJsonSchema } from "./jsonSchema.js";
import { WorkflowStore } from "./store.js";
import { interpolateRecord, interpolateValue, lookupPath } from "./template.js";
import type {
  WorkflowGateCheck,
  WorkflowRunReceipt,
  WorkflowRunRecord,
  WorkflowSpec,
  WorkflowStepSpec,
  WorkflowValidationIssue,
  WorkflowVerifyStatus,
} from "./types.js";
import {
  checkWorkflowCapabilities,
  inferredCapabilitiesForKind,
  validateWorkflowYaml,
} from "./validate.js";

export class WorkflowError extends Error {
  readonly code: string;
  readonly issues?: WorkflowValidationIssue[];

  constructor(code: string, message: string, issues?: WorkflowValidationIssue[]) {
    super(message);
    this.name = "WorkflowError";
    this.code = code;
    this.issues = issues;
  }
}

export interface WorkflowApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
  riskLevel: "medium" | "high";
  capability: CapabilityKey;
}

export interface WorkflowRunnerOptions {
  checkPath?: (target: string) => void;
  workspaceRoot: string;
  policy: PolicyEngine;
  audit: AuditLog;
  verifier: Verifier;
  snapshots?: SnapshotStore;
  vcs?: VcsService;
  store?: WorkflowStore;
  handlers?: Partial<Record<string, WorkflowStepHandler>>;
  isLockdownActive?: () => boolean;
  requestApproval?: (request: WorkflowApprovalRequest) => Promise<boolean>;
  now?: () => number;
}

export interface WorkflowRunRequest {
  scope?: WorkflowScope;
  path: string;
  inputs?: Record<string, unknown>;
  sessionId?: string;
  agentId?: string;
}

function auditEvent(
  audit: AuditLog,
  input: {
    sessionId: string;
    agentId: string;
    code: string;
    outcome: "allow" | "block";
    reason?: string;
    evidenceSha256?: string;
  }
): void {
  audit.append({
    sessionId: input.sessionId,
    agentId: input.agentId,
    toolName: "workflows",
    hookId: "workflow-runner",
    outcome: input.outcome,
    code: input.code,
    reason: input.reason,
    evidenceSha256: input.evidenceSha256,
  });
}

function stepCapabilities(step: WorkflowStepSpec): CapabilityKey[] {
  return [
    ...new Set([
      ...inferredCapabilitiesForKind(step.kind),
      ...(step.requiredCapabilities ?? []),
    ]),
  ];
}

function gateTarget(output: unknown, property: string): unknown {
  if (property === "output" || property === "") return output;
  if (property.startsWith("output.")) {
    return lookupPath(output, property.slice("output.".length));
  }
  return lookupPath(output, property);
}

export class WorkflowRunner {
  private readonly workspaceRoot: string;
  private readonly policy: PolicyEngine;
  private readonly audit: AuditLog;
  private readonly verifier: Verifier;
  private readonly snapshots?: SnapshotStore;
  private readonly vcs?: VcsService;
  private readonly store: WorkflowStore;
  private readonly handlers: Record<string, WorkflowStepHandler>;
  private readonly isLockdownActive: () => boolean;
  private readonly requestApproval?: WorkflowRunnerOptions["requestApproval"];
  private readonly now: () => number;
  private readonly inflight = new Map<string, AbortController>();

  private readonly checkPath?: WorkflowRunnerOptions["checkPath"];
  private progress(record: WorkflowRunRecord, type: string, payload: object = {}) {
    if (!record.botId) return;
    const events = (record.events ??= []);
    events.push({
      version: 1,
      eventId: randomUUID(),
      sequence: (events.at(-1)?.sequence ?? 0) + 1,
      timestamp: new Date(this.now()).toISOString(),
      botId: record.botId,
      runId: record.runId,
      type,
      payload,
    });
    if (events.length > 256) events.shift();
    this.store.save(record);
  }
  constructor(options: WorkflowRunnerOptions) {
    this.checkPath = options.checkPath;
    this.workspaceRoot = options.workspaceRoot;
    this.policy = options.policy;
    this.audit = options.audit;
    this.verifier = options.verifier;
    this.snapshots = options.snapshots;
    this.vcs = options.vcs;
    this.store = options.store ?? new WorkflowStore(options.workspaceRoot);
    this.handlers = { ...defaultHandlers(), ...(options.handlers ?? {}) };
    this.isLockdownActive = options.isLockdownActive ?? (() => false);
    this.requestApproval = options.requestApproval;
    this.now = options.now ?? (() => Date.now());
  }

  discover() {
    return discoverWorkflows(this.workspaceRoot);
  }

  validate(filePath: string, inputs?: Record<string, unknown>) {
    const file = readWorkflowFile(this.workspaceRoot, filePath);
    if (!file.ok) {
      return {
        ok: false as const,
        errors: [{ code: "INVALID_SPEC" as const, message: file.message }],
      };
    }
    return validateWorkflowYaml(file.source, {
      inputs,
      requireInputs: inputs !== undefined,
    });
  }

  status(runId: string): WorkflowRunRecord {
    const record = this.store.get(runId);
    if (!record) {
      throw new WorkflowError("RUN_NOT_FOUND", `Unknown workflow run '${runId}'.`);
    }
    return record;
  }

  listRuns(limit?: number): WorkflowRunRecord[] {
    return this.store.list(limit);
  }

  cancel(runId: string): WorkflowRunRecord {
    const record = this.status(runId);
    const controller = this.inflight.get(runId);
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
    if (record.state === "running" || record.state === "pending") {
      record.state = "cancelled";
      record.error = "Workflow run cancelled by operator.";
      record.finishedAt = new Date(this.now()).toISOString();
      this.store.save(record);
      auditEvent(this.audit, {
        sessionId: record.runId,
        agentId: "operator",
        code: "WORKFLOW_RUN_FAIL",
        outcome: "block",
        reason: record.error,
      });
    }
    return record;
  }

  close(): void {
    for (const controller of this.inflight.values()) {
      if (!controller.signal.aborted) controller.abort();
    }
    this.inflight.clear();
    this.store.close();
  }

  async run(request: WorkflowRunRequest): Promise<WorkflowRunRecord> {
    if (this.isLockdownActive()) {
      throw new WorkflowError(
        "INTEGRITY_LOCKDOWN",
        "INTEGRITY_LOCKDOWN: new workflow runs are blocked."
      );
    }

    if (
      request.scope &&
      (request.scope.workflowId !== request.path ||
        request.agentId !== request.scope.botId)
    )
      throw new Error("Workflow scope mismatch");
    this.checkPath?.(request.path);
    const file = readWorkflowFile(this.workspaceRoot, request.path);
    if (!file.ok) {
      throw new WorkflowError("INVALID_SPEC", file.message);
    }

    const validated = validateWorkflowYaml(file.source, {
      inputs: request.inputs ?? {},
      requireInputs: true,
    });
    if (!validated.ok) {
      throw new WorkflowError(
        validated.errors[0]?.code ?? "INVALID_SPEC",
        validated.errors.map((item) => item.message).join("; "),
        validated.errors
      );
    }

    const capabilityIssues = checkWorkflowCapabilities(validated.workflow, this.policy);
    if (capabilityIssues.length > 0) {
      throw new WorkflowError(
        "CAPABILITY_DENIED",
        capabilityIssues.map((item) => item.message).join("; "),
        capabilityIssues
      );
    }

    const sessionId = request.sessionId ?? "workflow";
    const agentId = request.agentId ?? "operator";
    const runId = newWorkflowRunId();
    const startedAtMs = this.now();
    const record: WorkflowRunRecord = {
      botId: request.scope?.botId,
      workflowId: request.scope?.workflowId,
      bindingRevision: request.scope?.bindingRevision,
      runId,
      path: file.relativePath,
      workflowName: validated.workflow.name,
      workflowVersion: validated.workflow.version,
      workflowHash: validated.workflowHash,
      inputHash: validated.inputHash ?? sha256Canonical(validated.resolvedInputs ?? {}),
      inputs: validated.resolvedInputs ?? {},
      state: "running",
      budget: validated.budget,
      steps: validated.workflow.steps.map((step) => ({
        id: step.id,
        name: step.name,
        kind: step.kind,
        status: "pending",
        inputs: {},
        attempts: 0,
      })),
      tokensUsed: 0,
      startedAt: new Date(startedAtMs).toISOString(),
    };
    this.store.save(record);

    const controller = new AbortController();
    this.inflight.set(runId, controller);

    auditEvent(this.audit, {
      sessionId: runId,
      agentId,
      code: "WORKFLOW_RUN_START",
      outcome: "allow",
      reason: `${validated.workflow.name}@${validated.workflow.version}`,
      evidenceSha256: record.workflowHash,
    });

    let worktreeCreated = false;
    try {
      let executionRoot = request.scope?.root ?? this.workspaceRoot;
      this.progress(record, "workflow.started");
      if (validated.workflow.worktree === true) {
        if (request.scope) throw new Error("Scoped worktrees unavailable");
        if (!this.vcs) {
          throw new WorkflowError(
            "INVALID_SPEC",
            "Workflow requested worktree isolation, but the VCS service is unavailable."
          );
        }
        const worktree = await this.vcs.create({
          runId,
          sessionId: runId,
          agentId,
        });
        worktreeCreated = true;
        executionRoot = worktree.path;
      }
      await this.execute(record, validated.workflow, {
        scope: request.scope,
        sessionId,
        agentId,
        startedAtMs,
        signal: controller.signal,
        executionRoot,
      });
    } catch (err: unknown) {
      if (record.state === "running") {
        record.state = controller.signal.aborted ? "cancelled" : "failed";
        record.error = err instanceof Error ? err.message : "Workflow run failed.";
        record.finishedAt = new Date(this.now()).toISOString();
        this.store.save(record);
        auditEvent(this.audit, {
          sessionId: runId,
          agentId,
          code: "WORKFLOW_RUN_FAIL",
          outcome: "block",
          reason: record.error,
        });
      }
      if (err instanceof WorkflowError) throw err;
      throw new WorkflowError(
        record.state === "cancelled" ? "CANCELLED" : "WORKFLOW_RUN_FAIL",
        record.error ?? "Workflow run failed."
      );
    } finally {
      if (worktreeCreated && this.vcs) {
        try {
          await this.vcs.remove({
            runId,
            sessionId: runId,
            agentId,
            automated: true,
          });
        } catch {
          // Best-effort teardown after completion, cancellation, or failure.
        }
      }
      this.progress(record, "workflow." + record.state);
      this.inflight.delete(runId);
    }

    return record;
  }

  private async execute(
    record: WorkflowRunRecord,
    workflow: WorkflowSpec,
    ctx: {
      scope?: WorkflowScope;
      sessionId: string;
      agentId: string;
      startedAtMs: number;
      signal: AbortSignal;
      executionRoot: string;
    }
  ): Promise<void> {
    const priorOutputs: Record<string, unknown> = {};
    const interpolationSteps: Record<string, { outputs: unknown }> = {};

    for (let index = 0; index < workflow.steps.length; index += 1) {
      if (ctx.signal.aborted) {
        throw new WorkflowError("CANCELLED", "Workflow run cancelled by operator.");
      }
      this.assertBudget(record, ctx.startedAtMs, index);

      const step = workflow.steps[index]!;
      const stepRecord = record.steps[index]!;
      const maxRetries =
        step.onFailure?.policy === "retry" ? (step.onFailure.maxRetries ?? 1) : 0;
      let lastError: string | undefined;
      let passed = false;

      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        stepRecord.attempts = attempt + 1;
        stepRecord.status = "running";
        this.store.save(record);
        try {
          const resolvedInputs = interpolateRecord(step.inputs, {
            inputs: record.inputs,
            steps: interpolationSteps,
          });
          stepRecord.inputs = resolvedInputs;
          ctx.scope?.checkActive();
          this.progress(record, "workflow.stepStarted", { stepId: step.id });
          for (const key of stepCapabilities(step)) ctx.scope?.authorize(key);
          await this.authorizeStep(step, resolvedInputs, record.runId, ctx);
          const handler = this.handlers[step.kind];
          if (!handler) {
            throw new Error(`No handler registered for step kind '${step.kind}'.`);
          }
          const handled = await handler({
            checkPath: ctx.scope?.checkPath ?? this.checkPath,
            kind: step.kind,
            inputs: resolvedInputs,
            workflowInputs: record.inputs,
            priorOutputs,
            workspaceRoot: this.workspaceRoot,
            executionRoot: ctx.executionRoot,
            blockedPathPatterns: this.policy.getSettings().blockedPathPatterns,
            sessionId: record.runId,
            agentId: ctx.agentId,
            snapshots: this.snapshots,
            audit: this.audit,
            signal: ctx.signal,
          });
          ctx.signal.throwIfAborted();
          record.tokensUsed += Math.max(0, Math.trunc(handled.tokensUsed ?? 0));
          this.assertBudget(record, ctx.startedAtMs, index + 1);

          const output = handled.output;
          const outputHash = sha256Canonical(output);
          const verification = await this.verifyStepOutput(
            workflow,
            step,
            resolvedInputs,
            output,
            record.runId,
            ctx,
            {
              inputs: record.inputs,
              steps: interpolationSteps,
            }
          );

          stepRecord.output = output;
          stepRecord.outputHash = outputHash;
          stepRecord.verifyStatus = verification.status;
          stepRecord.verifyReasons = verification.reasons;

          auditEvent(this.audit, {
            sessionId: record.runId,
            agentId: ctx.agentId,
            code: "WORKFLOW_STEP_DONE",
            outcome: verification.status === "VERIFY_PASS" ? "allow" : "block",
            reason: step.id,
            evidenceSha256: outputHash,
          });

          if (verification.status === "VERIFY_PASS") {
            auditEvent(this.audit, {
              sessionId: record.runId,
              agentId: ctx.agentId,
              code: "WORKFLOW_GATE_PASS",
              outcome: "allow",
              reason: step.id,
              evidenceSha256: verification.evidenceSha256,
            });
            stepRecord.status = "passed";
            this.progress(record, "workflow.stepCompleted", { stepId: step.id });
            priorOutputs[step.id] = output;
            interpolationSteps[step.id] = { outputs: output };
            passed = true;
            this.store.save(record);
            break;
          }

          auditEvent(this.audit, {
            sessionId: record.runId,
            agentId: ctx.agentId,
            code: "WORKFLOW_GATE_FAIL",
            outcome: "block",
            reason: verification.reasons.join("; ") || step.id,
            evidenceSha256: verification.evidenceSha256,
          });
          lastError = verification.reasons.join("; ") || "Step verification failed.";
        } catch (err: unknown) {
          lastError = err instanceof Error ? err.message : "Step execution failed.";
          stepRecord.error = lastError;
        }
      }

      if (passed) continue;

      const failurePolicy = step.onFailure?.policy ?? "fail";
      if (failurePolicy === "skip") {
        stepRecord.status = "skipped";
        stepRecord.error = lastError;
        this.store.save(record);
        continue;
      }

      stepRecord.status = "failed";
      stepRecord.error = lastError;
      record.state = "failed";
      record.error = lastError ?? `Step '${step.id}' failed.`;
      record.finishedAt = new Date(this.now()).toISOString();
      this.store.save(record);
      auditEvent(this.audit, {
        sessionId: record.runId,
        agentId: ctx.agentId,
        code: "WORKFLOW_RUN_FAIL",
        outcome: "block",
        reason: record.error,
      });
      throw new WorkflowError("WORKFLOW_RUN_FAIL", record.error);
    }

    const outputs = interpolateRecord(workflow.outputs.values, {
      inputs: record.inputs,
      steps: interpolationSteps,
    });
    if (workflow.outputs.schema !== undefined) {
      const schemaIssues = validateAgainstJsonSchema(
        outputs,
        workflow.outputs.schema,
        "outputs"
      );
      if (schemaIssues.length > 0) {
        throw new WorkflowError(
          "VERIFY_FAIL",
          schemaIssues.map((item) => item.message).join("; ")
        );
      }
    }

    const outputVerification = await this.verifyWorkflowOutputs(
      workflow,
      outputs,
      record.runId,
      ctx
    );
    if (outputVerification.status !== "VERIFY_PASS") {
      auditEvent(this.audit, {
        sessionId: record.runId,
        agentId: ctx.agentId,
        code: "WORKFLOW_GATE_FAIL",
        outcome: "block",
        reason: outputVerification.reasons.join("; ") || "workflow outputs",
        evidenceSha256: outputVerification.evidenceSha256,
      });
      throw new WorkflowError(
        "VERIFY_FAIL",
        outputVerification.reasons.join("; ") || "Workflow output verification failed."
      );
    }
    auditEvent(this.audit, {
      sessionId: record.runId,
      agentId: ctx.agentId,
      code: "WORKFLOW_GATE_PASS",
      outcome: "allow",
      reason: "workflow outputs",
      evidenceSha256: outputVerification.evidenceSha256,
    });

    const outputHash = sha256Canonical(outputs);
    const verificationOutcomes: Record<string, WorkflowVerifyStatus> = {};
    const stepOutputHashes: Record<string, string> = {};
    for (const step of record.steps) {
      if (step.outputHash) stepOutputHashes[step.id] = step.outputHash;
      if (step.verifyStatus) verificationOutcomes[step.id] = step.verifyStatus;
    }
    verificationOutcomes.outputs = outputVerification.status;

    const receiptBody = {
      workflowHash: record.workflowHash,
      inputHash: record.inputHash,
      stepOutputHashes,
      outputHash,
      verificationOutcomes,
    };
    const receipt: WorkflowRunReceipt = {
      runId: record.runId,
      workflowName: record.workflowName,
      workflowVersion: record.workflowVersion,
      ...receiptBody,
      receiptHash: sha256Canonical(receiptBody),
    };

    ctx.signal.throwIfAborted();
    record.outputs = outputs;
    record.outputHash = outputHash;
    record.receipt = receipt;
    record.state = "completed";
    record.finishedAt = new Date(this.now()).toISOString();
    this.store.save(record);
    auditEvent(this.audit, {
      sessionId: record.runId,
      agentId: ctx.agentId,
      code: "WORKFLOW_RUN_COMPLETE",
      outcome: "allow",
      reason: record.workflowName,
      evidenceSha256: receipt.receiptHash,
    });
  }

  private assertBudget(
    record: WorkflowRunRecord,
    startedAtMs: number,
    completedSteps: number
  ): void {
    if (completedSteps > record.budget.maxSteps) {
      throw new WorkflowError("BUDGET_VIOLATION", "Workflow exceeded maxSteps.");
    }
    if (this.now() - startedAtMs > record.budget.maxDurationMs) {
      throw new WorkflowError("BUDGET_VIOLATION", "Workflow exceeded maxDurationMs.");
    }
    if (record.tokensUsed > record.budget.maxTokens) {
      throw new WorkflowError("BUDGET_VIOLATION", "Workflow exceeded maxTokens.");
    }
  }

  private async authorizeStep(
    step: WorkflowStepSpec,
    args: Record<string, unknown>,
    runId: string,
    ctx: { sessionId: string; agentId: string }
  ): Promise<void> {
    const capabilities = stepCapabilities(step);
    if (capabilities.length === 0) return;

    const verdict = await this.policy.evaluate({
      agentId: ctx.agentId,
      sessionId: runId,
      toolName: `workflow.${step.kind}`,
      requiredCapabilities: capabilities,
      args,
      backend: "local",
      regulatoryMode: this.policy.getSettings().regulatory.enabled,
    });

    if (verdict.action === "block") {
      throw new Error(verdict.blockedBy?.reason ?? "Policy blocked workflow step.");
    }
    if (verdict.action === "require_approval") {
      if (!this.requestApproval) {
        throw new Error(
          verdict.approval?.summary ?? "Workflow step requires operator approval."
        );
      }
      const approved = await this.requestApproval({
        toolName: `workflow.${step.kind}`,
        args: verdict.args,
        summary: verdict.approval?.summary ?? `Approve workflow step '${step.id}'`,
        riskLevel: verdict.approval?.riskLevel ?? "medium",
        capability: capabilities[0]!,
      });
      if (!approved) {
        throw new Error("Operator denied workflow step approval.");
      }
    }
  }

  private async verifyStepOutput(
    workflow: WorkflowSpec,
    step: WorkflowStepSpec,
    args: Record<string, unknown>,
    output: unknown,
    runId: string,
    ctx: { sessionId: string; agentId: string; signal: AbortSignal },
    interpolation: {
      inputs: Record<string, unknown>;
      steps: Record<string, { outputs: unknown }>;
    }
  ): Promise<{
    status: WorkflowVerifyStatus;
    reasons: string[];
    evidenceSha256: string;
  }> {
    const reasons: string[] = [];
    if (step.outputSchema !== undefined) {
      for (const schemaIssue of validateAgainstJsonSchema(
        output,
        step.outputSchema,
        "output"
      )) {
        reasons.push(schemaIssue.message);
      }
    }
    for (const check of step.gate?.checks ?? []) {
      reasons.push(...this.evaluateGateCheck(check, output, interpolation));
    }

    const proposal = createProposal({
      id: `wf-${runId}-${step.id}`,
      sessionId: runId,
      origin: "workflow",
      toolName: `workflow.${step.kind}`,
      args,
      createdAt: "1970-01-01T00:00:00.000Z",
    });
    const capabilities = stepCapabilities(step);
    const verdict = await this.verifier.verify(
      proposal,
      {
        name: `workflow.${step.kind}`,
        requiredCapabilities: capabilities.length > 0 ? capabilities : undefined,
        verify: () =>
          reasons.length === 0
            ? { passed: true }
            : { passed: false, reason: reasons.join("; ") },
        postVerify: (_toolArgs, result) => {
          const postReasons: string[] = [];
          if (step.outputSchema !== undefined) {
            for (const schemaIssue of validateAgainstJsonSchema(
              result,
              step.outputSchema,
              "output"
            )) {
              postReasons.push(schemaIssue.message);
            }
          }
          return postReasons.length === 0
            ? { passed: true }
            : { passed: false, reason: postReasons.join("; ") };
        },
      },
      {
        sessionId: runId,
        agentId: ctx.agentId,
        origin: "workflow",
        workspaceRoot: this.workspaceRoot,
        requiredCapabilities: capabilities.length > 0 ? capabilities : undefined,
        approvalSatisfied: true,
        signal: ctx.signal,
      }
    );

    const post = await this.verifier.postCheck(
      proposal,
      {
        name: `workflow.${step.kind}`,
        postVerify: (_toolArgs, result) => {
          if (step.outputSchema === undefined) return { passed: true };
          const schemaIssues = validateAgainstJsonSchema(
            result,
            step.outputSchema,
            "output"
          );
          return schemaIssues.length === 0
            ? { passed: true }
            : {
                passed: false,
                reason: schemaIssues.map((item) => item.message).join("; "),
              };
        },
      },
      output,
      {
        sessionId: runId,
        agentId: ctx.agentId,
        origin: "workflow",
        workspaceRoot: this.workspaceRoot,
        approvalSatisfied: true,
        signal: ctx.signal,
      }
    );

    if (verdict.status !== "pass") {
      reasons.push(...verdict.reasons);
    }
    if (!post.passed) {
      reasons.push(post.reason ?? "Step post-check failed.");
    }

    return {
      status: reasons.length === 0 ? "VERIFY_PASS" : "VERIFY_FAIL",
      reasons,
      evidenceSha256: verdict.evidenceSha256,
    };
  }

  private evaluateGateCheck(
    check: WorkflowGateCheck,
    output: unknown,
    interpolation: {
      inputs: Record<string, unknown>;
      steps: Record<string, { outputs: unknown }>;
    }
  ): string[] {
    if ("jsonSchema" in check) {
      return validateAgainstJsonSchema(output, check.jsonSchema, "output").map(
        (item) => item.message
      );
    }
    const actual = gateTarget(output, check.property);
    const expected = interpolateValue(check.equals, interpolation);
    if (sha256Canonical(actual) !== sha256Canonical(expected)) {
      return [`Gate property '${check.property}' did not match the expected value.`];
    }
    return [];
  }

  private async verifyWorkflowOutputs(
    workflow: WorkflowSpec,
    outputs: Record<string, unknown>,
    runId: string,
    ctx: { sessionId: string; agentId: string; signal: AbortSignal }
  ): Promise<{
    status: WorkflowVerifyStatus;
    reasons: string[];
    evidenceSha256: string;
  }> {
    const reasons: string[] = [];
    if (workflow.outputs.schema !== undefined) {
      for (const schemaIssue of validateAgainstJsonSchema(
        outputs,
        workflow.outputs.schema,
        "outputs"
      )) {
        reasons.push(schemaIssue.message);
      }
    }
    const proposal = createProposal({
      id: `wf-${runId}-outputs`,
      sessionId: runId,
      origin: "workflow",
      toolName: "workflow.outputs",
      args: outputs,
      createdAt: "1970-01-01T00:00:00.000Z",
    });
    const verdict = await this.verifier.verify(
      proposal,
      {
        name: "workflow.outputs",
        verify: () =>
          reasons.length === 0
            ? { passed: true }
            : { passed: false, reason: reasons.join("; ") },
      },
      {
        sessionId: runId,
        agentId: ctx.agentId,
        origin: "workflow",
        workspaceRoot: this.workspaceRoot,
        approvalSatisfied: true,
        signal: ctx.signal,
      }
    );
    if (verdict.status !== "pass") reasons.push(...verdict.reasons);
    return {
      status: reasons.length === 0 ? "VERIFY_PASS" : "VERIFY_FAIL",
      reasons,
      evidenceSha256: verdict.evidenceSha256,
    };
  }
}