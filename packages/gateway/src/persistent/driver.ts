import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { LocalBackend } from "@vanta-prime/backends";
import type { MemoryStore } from "@vanta-prime/memory";
import type { AuditLog, PolicyEngine, VantaSecuritySettings } from "@vanta-prime/policy";
import {
  systemAgentContext,
  type AgentRuntime,
  type LlmProvider,
  type RegisteredTool,
  type RunTurnResult,
  type ToolCall,
} from "@vanta-prime/runtime";
import type { SkillRegistry } from "@vanta-prime/skills";
import {
  COMPACTION_RECENT_TURNS,
  SPECIALIST_HISTORY_MAX,
  SPECIALIST_SUMMARY_MAX,
  checkBudgets,
  checkDuplicate,
  clampGateTimeoutMs,
  clampWaitForRun,
  compactHistory,
  detectStuck,
  emptyLedger,
  emptyUsage,
  fingerprintRound,
  isSideEffectTool,
  isTerminalState,
  newRunId,
  parseSpecialistTasks,
  recordSideEffect,
  recordSuppression,
  remainingWallClockMs,
  resolveBudget,
  resolveCompactionThresholdChars,
  resolveConcurrencySlots,
  shouldCompactHistory,
  sideEffectKey,
  startInterruptibleWait,
  summarizeArgs,
  transition,
  PersistentRunStore,
  applyTaskLedgerUpdate,
  emptyTaskLedger,
  clipTaskText,
  TASK_PLAN_SUMMARY_MAX,
  type BudgetConfig,
  type BudgetProfile,
  type CompletionContract,
  type InterruptibleWaitHandle,
  type PersistentPauseReason,
  type PersistentRun,
  type RoundCheckpoint,
  type RunOrigin,
  type SpecialistInvocation,
  type TaskLedgerUpdate,
  type VerificationGate,
} from "@vanta-prime/persistent";
import {
  classifyFailure,
  createProposal,
  fallbackDirective,
  formatFailureTelemetry,
  restoreWorkspaceCheckpoint,
  type EvidenceRecord,
  type EvidenceStore,
  type SnapshotStore,
  type Verifier,
} from "@vanta-prime/verify";
import type { CaptureFailureEvidenceInput } from "../evidenceCapture.js";
import type { ApprovalBroker } from "../approvals.js";
import {
  formatSpecialistToolResult,
  runSpecialistTasks,
  type SpecialistRunnerServices,
} from "./specialists.js";
import { buildPersistentTools } from "./tools.js";

const GATE_AGENT_ID = "persistent-gate";
const HUMAN_ORIGINS = new Set(["operator_console", "human_turn"]);

export interface PersistentDriverServices {
  workspaceRoot: string;
  runtime: AgentRuntime;
  policy: PolicyEngine;
  audit: AuditLog;
  approvals: ApprovalBroker;
  localBackend: LocalBackend;
  memory: MemoryStore;
  skills: SkillRegistry;
  getProvider: () => LlmProvider;
  getModel: () => string;
  verifier?: Verifier;
  evidenceStore?: EvidenceStore;
  captureFailureEvidence?: (
    input: CaptureFailureEvidenceInput
  ) => Promise<EvidenceRecord>;
  flushEvidence?: () => Promise<void>;
  getSettings: () => VantaSecuritySettings;
  isLockdownActive: () => boolean;
  broadcast: (event: string, params: Record<string, unknown>) => void;
  killSessionSubagents?: (sessionId: string, reason: string) => Promise<void>;
  killAllSubagents?: (reason: string) => Promise<void>;
  snapshots: SnapshotStore;
}

interface QueueJob<T> {
  kind: "human" | "continuation";
  run: (controller: AbortController) => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  controller: AbortController;
}

interface SessionQueueState {
  pumping: boolean;
  human: Array<QueueJob<unknown>>;
  continuation: Array<QueueJob<unknown>>;
  controllers: Set<AbortController>;
}

export class SessionTurnQueue {
  private readonly sessions = new Map<string, SessionQueueState>();

  private stateFor(sessionId: string): SessionQueueState {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = {
        pumping: false,
        human: [],
        continuation: [],
        controllers: new Set(),
      };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  enqueue<T>(
    sessionId: string,
    kind: "human" | "continuation",
    run: (controller: AbortController) => Promise<T>
  ): Promise<T> {
    const state = this.stateFor(sessionId);
    const controller = new AbortController();
    state.controllers.add(controller);
    return new Promise<T>((resolve, reject) => {
      const job: QueueJob<T> = { kind, run, resolve, reject, controller };
      if (kind === "human") state.human.push(job as QueueJob<unknown>);
      else state.continuation.push(job as QueueJob<unknown>);
      void this.pump(sessionId);
    });
  }

  abortSession(sessionId: string): boolean {
    const state = this.sessions.get(sessionId);
    if (!state) return false;
    let aborted = false;
    for (const controller of state.controllers) {
      if (!controller.signal.aborted) {
        controller.abort();
        aborted = true;
      }
    }
    return aborted;
  }

  abortAll(): void {
    for (const sessionId of this.sessions.keys()) {
      this.abortSession(sessionId);
    }
  }

  private async pump(sessionId: string): Promise<void> {
    const state = this.stateFor(sessionId);
    if (state.pumping) return;
    state.pumping = true;
    try {
      while (state.human.length > 0 || state.continuation.length > 0) {
        const job = state.human.shift() ?? state.continuation.shift();
        if (!job) break;
        try {
          const value = await job.run(job.controller);
          job.resolve(value);
        } catch (err: unknown) {
          job.reject(err);
        } finally {
          state.controllers.delete(job.controller);
        }
      }
    } finally {
      state.pumping = false;
      if (state.human.length === 0 && state.continuation.length === 0) {
        this.sessions.delete(sessionId);
      } else {
        void this.pump(sessionId);
      }
    }
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function requireContract(value: unknown): CompletionContract {
  if (!value || typeof value !== "object") {
    throw new Error("contract is required.");
  }
  const input = value as Record<string, unknown>;
  const fields: Array<keyof CompletionContract> = [
    "outcome",
    "verification",
    "constraints",
    "boundaries",
    "stopWhen",
  ];
  const contract = {} as CompletionContract;
  for (const field of fields) {
    const text = input[field];
    if (typeof text !== "string" || !text.trim()) {
      throw new Error(`contract.${field} must be a non-empty string.`);
    }
    contract[field] = text.trim();
  }
  return contract;
}

function parseGates(value: unknown): VerificationGate[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("gates must be an array.");
  return value.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new Error(`gates[${index}] must be an object.`);
    }
    const gate = item as Record<string, unknown>;
    const command = typeof gate.command === "string" ? gate.command.trim() : "";
    if (!command) throw new Error(`gates[${index}].command is required.`);
    const id =
      typeof gate.id === "string" && gate.id.trim()
        ? gate.id.trim()
        : `gate-${index + 1}`;
    const parsed: VerificationGate = {
      id,
      command,
      timeoutMs: clampGateTimeoutMs(gate.timeoutMs),
    };
    if (typeof gate.description === "string" && gate.description.trim()) {
      parsed.description = gate.description.trim();
    }
    return parsed;
  });
}

function parseOrigin(value: unknown): RunOrigin {
  if (value === "operator_console" || value === "human_turn") return value;
  throw new Error("origin must be operator_console or human_turn.");
}

function parseProfile(value: unknown): BudgetProfile {
  if (value === "local" || value === "frontier") return value;
  throw new Error("profile must be local or frontier.");
}

export class PersistentDriver {
  readonly queue = new SessionTurnQueue();
  private readonly store: PersistentRunStore;
  private readonly finishRequested = new Map<string, string>();
  private readonly pauseRequested = new Set<string>();
  private readonly waits = new Map<
    string,
    { handle: InterruptibleWaitHandle; reason: string }
  >();
  private closed = false;
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(private readonly services: PersistentDriverServices) {
    this.store = new PersistentRunStore(services.workspaceRoot);
  }

  hasActiveRun(sessionId: string): boolean {
    const run = this.store.load(sessionId);
    return Boolean(run && run.state === "active");
  }

  status(sessionId?: string): PersistentRun | { runs: PersistentRun[] } {
    if (sessionId) {
      const run = this.store.load(sessionId);
      if (!run) throw new Error("No persistent run for this session.");
      if (!Array.isArray(run.checkpoints)) run.checkpoints = [];
      return run;
    }
    return { runs: this.store.listAll() };
  }

  list(): PersistentRun[] {
    return this.store.listAll();
  }

  recordFinish(sessionId: string, summary: string): string {
    const run = this.requireRun(sessionId);
    if (run.state !== "active") {
      throw new Error("persistent_finish is only valid for an active run.");
    }
    this.finishRequested.set(sessionId, summary);
    return JSON.stringify({ recorded: true, summary });
  }

  modelPause(sessionId: string): string {
    this.pauseRequested.add(sessionId);
    return JSON.stringify({ paused: true, reason: "model_paused" });
  }

  recoverOnBoot(): void {
    for (const run of this.store.listAll()) {
      if (run.state !== "active") continue;
      const pausedAt = run.updatedAt;
      const recovered = this.applyPause(run, "gateway_restarted", pausedAt);
      this.persistAndEmit(recovered, "PERSISTENT_PAUSED_RESTART", "allow");
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.interruptAllWaits("gateway_shutdown");
    this.queue.abortAll();
    await Promise.allSettled([...this.inflight]);
    await this.services.killAllSubagents?.("gateway_restarted");
    for (const run of this.store.listAll()) {
      if (run.state !== "active") continue;
      const paused = this.applyPause(run, "gateway_restarted", nowIso());
      this.persistAndEmit(paused, "PERSISTENT_PAUSED_RESTART", "allow");
    }
  }

  async pauseAll(reason: PersistentPauseReason): Promise<void> {
    for (const run of this.store.listNonTerminal()) {
      if (run.state !== "active") continue;
      this.interruptWait(run.sessionId, reason);
      this.queue.abortSession(run.sessionId);
      await this.services.killSessionSubagents?.(run.sessionId, reason);
      const paused = this.applyPause(run, reason, nowIso());
      this.persistAndEmit(paused, "PERSISTENT_PAUSED", "allow");
    }
  }

  activeConcurrencySlots(): number {
    const active = this.store.listNonTerminal();
    if (active.length === 0) return 1;
    return Math.max(...active.map((run) => run.concurrencySlots), 1);
  }

  chargeSubagentUsage(parentRunId: string, tokens: number, activeMs: number): void {
    const run = this.store.listAll().find((item) => item.runId === parentRunId);
    if (!run) return;
    run.usage.totalTokens += Math.max(0, tokens);
    run.usage.activeMs += Math.max(0, activeMs);
    run.updatedAt = nowIso();
    this.store.save(run);
    this.emit(run);
  }

  async start(params: Record<string, unknown>, agentId: string): Promise<PersistentRun> {
    this.assertOperational();
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    if (!sessionId) throw new Error("sessionId is required.");
    if (sessionId.startsWith("cron_")) {
      throw new Error("Persistent runs cannot start on cron sessions.");
    }
    const origin = parseOrigin(params.origin ?? "operator_console");
    if (!HUMAN_ORIGINS.has(origin)) {
      throw new Error("Persistent runs can only start from a human origin.");
    }
    const existing = this.store.load(sessionId);
    if (existing && !isTerminalState(existing.state)) {
      throw new Error("A persistent run is already open for this session.");
    }
    const profile = parseProfile(params.profile ?? "local");
    const budget = resolveBudget(
      profile,
      params.budget && typeof params.budget === "object"
        ? (params.budget as Partial<BudgetConfig>)
        : undefined
    );
    const createdAt = nowIso();
    const run: PersistentRun = {
      version: 1,
      runId: newRunId(),
      sessionId,
      agentId,
      origin,
      state: "active",
      profile,
      budget,
      usage: emptyUsage(createdAt),
      contract: requireContract(params.contract),
      gates: parseGates(params.gates),
      allowUnverifiedCompletion: params.allowUnverifiedCompletion === true,
      gateResults: [],
      fingerprints: [],
      ledger: emptyLedger(),
      waitingUntil: null,
      waitReason: null,
      concurrencySlots: resolveConcurrencySlots(profile, params.concurrencySlots),
      specialistCount: 0,
      recentSpecialists: [],
      compactionCount: 0,
      compactionThresholdChars: resolveCompactionThresholdChars(
        profile,
        params.compactionThresholdChars
      ),
      checkpoints: [],
      createdAt,
      updatedAt: createdAt,
    };
    this.store.save(run);
    this.audit(run, "PERSISTENT_STARTED", "allow", "Persistent run started");
    this.emit(run);
    const prompt =
      typeof params.prompt === "string" && params.prompt.trim()
        ? params.prompt.trim()
        : run.contract.outcome;
    this.scheduleContinuation(run.sessionId, prompt);
    return run;
  }

  async pause(sessionId: string): Promise<PersistentRun> {
    const run = this.requireRun(sessionId);
    this.interruptWait(sessionId, "operator_paused");
    this.queue.abortSession(sessionId);
    await this.services.killSessionSubagents?.(sessionId, "parent_paused");
    const paused = this.applyPause(run, "operator_paused", nowIso());
    this.persistAndEmit(paused, "PERSISTENT_PAUSED", "allow");
    return paused;
  }

  async resume(sessionId: string, caller: string): Promise<PersistentRun> {
    this.assertOperational();
    if (caller !== "operator") {
      throw new Error("persistent.resume is operator-only.");
    }
    const run = this.requireRun(sessionId);
    const resumed = transition(run, { type: "resume", at: nowIso() });
    this.store.save(resumed);
    this.audit(resumed, "PERSISTENT_RESUMED", "allow", "Persistent run resumed");
    this.emit(resumed);
    this.scheduleContinuation(sessionId);
    return resumed;
  }

  async stop(sessionId: string): Promise<PersistentRun> {
    const run = this.requireRun(sessionId);
    this.interruptWait(sessionId, "operator_stopped");
    this.queue.abortSession(sessionId);
    await this.services.killSessionSubagents?.(sessionId, "parent_stopped");
    const stopped = transition(run, {
      type: "stop",
      reason: "operator_stopped",
      at: nowIso(),
    });
    this.store.save(stopped);
    this.audit(stopped, "PERSISTENT_STOPPED", "allow", "Persistent run stopped");
    this.emit(stopped);
    return stopped;
  }

  enqueueHuman<T>(
    sessionId: string,
    run: (controller: AbortController) => Promise<T>
  ): Promise<T> {
    if (this.waits.has(sessionId)) {
      this.interruptWait(sessionId, "human_preempted");
      this.queue.abortSession(sessionId);
    }
    return this.queue.enqueue(sessionId, "human", run);
  }

  async waitFor(
    sessionId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const run = this.requireRun(sessionId);
    if (run.state !== "active") {
      throw new Error("persistent_wait is only valid for an active run.");
    }
    const reason =
      typeof args.reason === "string" && args.reason.trim()
        ? args.reason.trim().slice(0, 200)
        : "persistent_wait";
    const clamped = clampWaitForRun(run, args.durationMs, Date.now());
    if (clamped.durationMs <= 0) {
      return JSON.stringify({
        waited: false,
        interrupted: false,
        durationMs: 0,
        reason: "wall_clock_exhausted",
      });
    }
    const waitingUntil = new Date(Date.now() + clamped.durationMs).toISOString();
    run.waitingUntil = waitingUntil;
    run.waitReason = reason;
    run.updatedAt = nowIso();
    this.store.save(run);
    this.audit(run, "PERSISTENT_WAIT_STARTED", "allow", reason);
    this.emit(run);

    const handle = startInterruptibleWait(clamped.durationMs, signal);
    this.waits.set(sessionId, { handle, reason });
    const outcome = await handle.promise;
    this.waits.delete(sessionId);

    const current = this.store.load(sessionId) ?? run;
    current.waitingUntil = null;
    current.waitReason = null;
    current.updatedAt = nowIso();
    this.store.save(current);
    if (outcome === "interrupted" || signal?.aborted) {
      this.audit(current, "PERSISTENT_WAIT_INTERRUPTED", "allow", reason);
      this.emit(current);
      return JSON.stringify({
        waited: true,
        interrupted: true,
        durationMs: clamped.durationMs,
        reason,
      });
    }
    this.audit(current, "PERSISTENT_WAIT_COMPLETED", "allow", reason);
    this.emit(current);
    return JSON.stringify({
      waited: true,
      interrupted: false,
      durationMs: clamped.durationMs,
      clamped: clamped.clamped,
      reason,
    });
  }

  async consultSpecialists(
    sessionId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const run = this.requireRun(sessionId);
    if (run.state !== "active") {
      throw new Error("persistent_consult_specialists is only valid for an active run.");
    }
    const tasks = parseSpecialistTasks(args.tasks);
    this.audit(run, "PERSISTENT_SPECIALIST_STARTED", "allow", `${tasks.length} specialist task(s)`);
    const remaining = remainingWallClockMs(run, Date.now());
    const outcome = await runSpecialistTasks({
      services: this.specialistServices(),
      sessionId,
      parentAgentId: run.agentId,
      tasks,
      slots: run.concurrencySlots,
      signal,
      deadlineAt: Date.now() + remaining,
    });

    const current = this.store.load(sessionId) ?? run;
    current.usage.totalTokens += outcome.tokens;
    if (outcome.tokens > 0) current.usage.tokensEstimated = current.usage.tokensEstimated;
    const invocations: SpecialistInvocation[] = outcome.results.map((result, index) => ({
      id: `sp_${current.specialistCount + index + 1}`,
      role: result.role,
      at: nowIso(),
      status: result.status === "completed" ? "completed" : "aborted",
      summary: result.summary.slice(0, SPECIALIST_SUMMARY_MAX),
      tokens: result.tokens,
    }));
    current.specialistCount += invocations.length;
    current.recentSpecialists = [...current.recentSpecialists, ...invocations].slice(
      -SPECIALIST_HISTORY_MAX
    );
    current.updatedAt = nowIso();
    this.store.save(current);

    const aborted = outcome.results.some((result) => result.status === "aborted") || signal?.aborted;
    this.audit(
      current,
      aborted ? "PERSISTENT_SPECIALIST_ABORTED" : "PERSISTENT_SPECIALIST_COMPLETED",
      aborted ? "block" : "allow",
      outcome.results.map((result) => `${result.role}:${result.status}`).join(", ")
    );
    this.emit(current);

    const redacted = await this.services.policy.redactOutput(
      {
        agentId: current.agentId,
        sessionId,
        toolName: "persistent_consult_specialists",
        args,
        backend: "local",
        regulatoryMode: this.services.getSettings().regulatory.enabled,
      },
      formatSpecialistToolResult(outcome.results)
    );
    return redacted.output;
  }

  extraToolsFor(sessionId: string, origin: string | undefined): RegisteredTool[] {
    return buildPersistentTools({ origin, sessionId, driver: this });
  }

  checkpoints(sessionId: string): { sessionId: string; checkpoints: RoundCheckpoint[] } {
    const run = this.requireRun(sessionId);
    return { sessionId, checkpoints: run.checkpoints ?? [] };
  }

  async updatePlan(sessionId: string, args: Record<string, unknown>): Promise<string> {
    const run = this.requireRun(sessionId);
    if (run.state !== "active") {
      throw new Error("persistent_plan_update is only valid for an active run.");
    }
    const redacted = await this.redactPlanArgs(run, args);
    const update = this.parsePlanUpdate(redacted);
    this.validateEvidence(run, update);
    const current = run.taskLedger ?? emptyTaskLedger(nowIso());
    run.taskLedger = applyTaskLedgerUpdate(current, { ...update, at: nowIso() });
    run.updatedAt = nowIso();
    this.store.save(run);
    this.audit(run, "PERSISTENT_PLAN_UPDATED", "allow", run.taskLedger.planSummary || "plan updated");
    this.emit(run);
    return JSON.stringify({ updated: true, taskLedger: run.taskLedger });
  }

  async rollback(
    sessionId: string,
    params: Record<string, unknown>,
    caller: string
  ): Promise<PersistentRun> {
    if (caller !== "operator") {
      throw new Error("persistent.rollback is operator-only.");
    }
    let run = this.requireRun(sessionId);
    if (run.state === "active") {
      run = await this.pause(sessionId);
    }
    const checkpoint = this.resolveCheckpoint(run, params);
    const restored = await restoreWorkspaceCheckpoint(checkpoint.snapshotId, {
      workspaceRoot: this.services.workspaceRoot,
      auditLog: this.services.audit,
      sessionId,
      agentId: run.agentId,
    });
    if (!restored.restored) {
      throw new Error(restored.reason);
    }
    const current = this.store.load(sessionId) ?? run;
    current.updatedAt = nowIso();
    this.store.save(current);
    this.audit(
      current,
      "PERSISTENT_CHECKPOINT_RESTORED",
      "allow",
      `Restored round ${checkpoint.round} checkpoint ${checkpoint.snapshotId}`
    );
    this.emit(current);
    return current;
  }

  private scheduleContinuation(sessionId: string, prompt?: string): void {
    const job = this.queue
      .enqueue(sessionId, "continuation", async (controller) => {
        await this.runContinuationRound(sessionId, controller, prompt);
      })
      .catch(() => undefined);
    this.inflight.add(job);
    void job.finally(() => {
      this.inflight.delete(job);
    });
  }

  private async runContinuationRound(
    sessionId: string,
    controller: AbortController,
    prompt?: string
  ): Promise<void> {
    if (this.closed) return;
    let run = this.store.load(sessionId);
    if (!run || run.state !== "active") return;
    if (this.services.isLockdownActive()) {
      await this.pauseAll("operator_paused");
      return;
    }
    if (this.services.getSettings().regulatory.enabled) {
      const paused = this.applyPause(run, "regulatory_mode_enabled", nowIso());
      this.persistAndEmit(paused, "PERSISTENT_PAUSED", "allow");
      return;
    }

    const budgetHit = checkBudgets(run, Date.now());
    if (budgetHit) {
      this.finishBudget(run, budgetHit);
      return;
    }

    run = await this.maybeCompact(run);
    if (run.state !== "active") return;

    run = this.captureRoundCheckpoint(run);
    if (run.state !== "active") return;

    const remaining = remainingWallClockMs(run, Date.now());
    const deadlineAt = Date.now() + remaining;
    const deadlineTimer = setTimeout(() => {
      if (!controller.signal.aborted) controller.abort();
    }, Math.max(1, remaining));
    const userPrompt = prompt ?? this.buildContinuationPrompt(run);
    const toolCalls: ToolCall[] = [];
    let blockedForLedger = false;

    let result: RunTurnResult;
    try {
      result = await this.services.runtime.runTurn({
        sessionId,
        agentContext: systemAgentContext({
          agentId: run.agentId,
          workspaceRoot: this.services.workspaceRoot,
          settings: this.services.getSettings(),
        }),
        userPrompt,
        settings: this.services.getSettings(),
        origin: run.origin,
        approvalSource: "persistent.round",
        signal: controller.signal,
        deadlineAt,
        extraTools: this.extraToolsFor(sessionId, run.origin),
        requestApproval: (req) =>
          this.services.approvals.request({
            ...req,
            agentId: run!.agentId,
            sessionId,
            source: "persistent.round",
            signal: controller.signal,
          }),
        turnHooks: {
          onToolCall: (call) => {
            toolCalls.push(call);
          },
          beforeToolExecute: async ({ call, args }) => {
            const tool = this.services.runtime.getRegisteredTool(call.name);
            if (
              !isSideEffectTool(
                call.name,
                tool?.requiredCapabilities ??
                  (tool?.requiredCapability ? [tool.requiredCapability] : undefined)
              )
            ) {
              return;
            }
            const current = this.store.load(sessionId);
            if (!current) return;
            const key = sideEffectKey(call.name, args);
            const duplicate = checkDuplicate(current.ledger, key);
            if (!duplicate.suppress) {
              const summary = await this.redactSummary(current, call.name, args);
              current.ledger = recordSideEffect(current.ledger, {
                key,
                toolName: call.name,
                argsSummary: summary,
                round: current.usage.roundsCompleted + 1,
                at: nowIso(),
                status: "started",
              });
              current.updatedAt = nowIso();
              this.store.save(current);
              return;
            }
            current.ledger = recordSuppression(current.ledger, key);
            current.updatedAt = nowIso();
            this.store.save(current);
            if (duplicate.block) {
              blockedForLedger = true;
            }
            return {
              skip: true as const,
              result: JSON.stringify({
                suppressed: true,
                reason: "duplicate_side_effect",
                key,
              }),
            };
          },
          afterToolExecute: async ({ call, args, error }) => {
            const current = this.store.load(sessionId);
            if (!current) return;
            if (
              !isSideEffectTool(
                call.name,
                this.services.runtime.getRegisteredTool(call.name)?.requiredCapabilities
              )
            ) {
              return;
            }
            const key = sideEffectKey(call.name, args);
            const existing = current.ledger.entries.find((entry) => entry.key === key);
            if (!existing || existing.status !== "started") return;
            current.ledger = recordSideEffect(current.ledger, {
              key,
              toolName: call.name,
              argsSummary: existing.argsSummary,
              round: existing.round,
              at: nowIso(),
              status: error ? "failed" : "succeeded",
            });
            current.updatedAt = nowIso();
            this.store.save(current);
          },
        },
        onTextDelta: (delta) => {
          this.services.broadcast("agent.delta", { sessionId, delta });
        },
      });
    } catch (err: unknown) {
      clearTimeout(deadlineTimer);
      run = this.store.load(sessionId) ?? run;
      if (run.state !== "active") return;
      if (controller.signal.aborted) {
        if (remainingWallClockMs(run, Date.now()) <= 0) {
          this.finishBudget(run, "max_wall_clock");
        }
        return;
      }
      run.usage.consecutiveErrors += 1;
      run.updatedAt = nowIso();
      this.store.save(run);
      const afterError = checkBudgets(run, Date.now());
      if (afterError) this.finishBudget(run, afterError);
      else this.scheduleContinuation(sessionId);
      return;
    }

    clearTimeout(deadlineTimer);
    await this.services.flushEvidence?.();
    if (result.toolErrors?.length && this.services.captureFailureEvidence) {
      for (const toolError of result.toolErrors) {
        await this.services.captureFailureEvidence({
          source: "tool_error",
          sessionId: run.sessionId,
          runId: run.runId,
          agentId: run.agentId,
          failureClass: toolError.failureClass,
          summary: toolError.message,
          toolName: toolError.toolName,
          trajectoryExcerpts: [
            {
              step: run.usage.roundsCompleted + 1,
              kind: "tool_error",
              content: `${toolError.toolName}: ${toolError.message}`,
            },
          ],
        });
      }
    }
    run = this.store.load(sessionId) ?? run;
    if (run.state !== "active") return;
    if (
      result.cancelled ||
      result.stopReason === "cancelled" ||
      result.stopReason === "deadline" ||
      remainingWallClockMs(run, Date.now()) <= 0
    ) {
      if (remainingWallClockMs(run, Date.now()) <= 0 || result.stopReason === "deadline") {
        this.finishBudget(run, "max_wall_clock");
      }
      return;
    }

    run.usage.roundsCompleted += 1;
    if (result.usage) {
      run.usage.totalTokens += result.usage.totalTokens;
      if (result.usage.estimated) run.usage.tokensEstimated = true;
    } else {
      run.usage.totalTokens += Math.max(1, Math.ceil((result.output || "").length / 2));
      run.usage.tokensEstimated = true;
    }
    if (result.stopReason === "provider_error") {
      run.usage.consecutiveErrors += 1;
    } else {
      run.usage.consecutiveErrors = 0;
    }

    const fingerprint = fingerprintRound({
      round: run.usage.roundsCompleted,
      toolCalls: toolCalls.map((call) => ({
        name: call.name,
        arguments: call.arguments,
      })),
      assistantText: result.output,
      ledgerSize: run.ledger.entries.length,
      gatePassCount: run.gateResults.filter((gate) => gate.status === "passed").length,
    });
    run.fingerprints = [...run.fingerprints, fingerprint];
    run.updatedAt = nowIso();
    this.store.save(run);

    if (remainingWallClockMs(run, Date.now()) <= 0) {
      this.finishBudget(run, "max_wall_clock");
      return;
    }

    if (blockedForLedger) {
      const blocked = transition(run, {
        type: "block",
        reason: "repeated_side_effect",
        at: nowIso(),
      });
      await this.captureRunEvidence(blocked, "persistent_run", "repeated_side_effect", [
        {
          step: blocked.usage.roundsCompleted,
          kind: "assistant_note",
          content: "Persistent run blocked: repeated_side_effect",
        },
      ]);
      this.persistAndEmit(blocked, "PERSISTENT_BLOCKED_STUCK", "block");
      return;
    }

    const stuck = detectStuck(run.fingerprints, run.budget.stuckRounds);
    if (stuck) {
      const blocked = transition(run, {
        type: "block",
        reason: stuck,
        at: nowIso(),
      });
      await this.captureRunEvidence(blocked, "persistent_run", stuck, [
        {
          step: blocked.usage.roundsCompleted,
          kind: "assistant_note",
          content: `Persistent run blocked: ${stuck}`,
        },
      ]);
      this.persistAndEmit(blocked, "PERSISTENT_BLOCKED_STUCK", "block");
      return;
    }

    if (this.pauseRequested.has(sessionId)) {
      this.pauseRequested.delete(sessionId);
      const paused = this.applyPause(run, "model_paused", nowIso());
      this.persistAndEmit(paused, "PERSISTENT_PAUSED", "allow");
      return;
    }

    const finishSummary = this.finishRequested.get(sessionId);
    if (finishSummary) {
      this.finishRequested.delete(sessionId);
      run.pendingFinish = {
        summary: finishSummary,
        round: run.usage.roundsCompleted,
      };
      this.store.save(run);
      await this.evaluateFinish(run);
      return;
    }

    const afterRound = checkBudgets(run, Date.now());
    if (afterRound) {
      this.finishBudget(run, afterRound);
      return;
    }

    if (!this.closed && this.store.load(sessionId)?.state === "active") {
      this.scheduleContinuation(sessionId);
    }
  }

  private async evaluateFinish(run: PersistentRun): Promise<void> {
    if (run.gates.length === 0) {
      if (run.allowUnverifiedCompletion) {
        const completed = transition(run, { type: "complete", at: nowIso() });
        this.persistAndEmit(completed, "PERSISTENT_COMPLETED", "allow");
        return;
      }
      const paused = this.applyPause(run, "model_paused", nowIso());
      paused.failureMessage = "model reports done; no gates configured";
      this.persistAndEmit(paused, "PERSISTENT_PAUSED", "allow");
      return;
    }

    let allPassed = true;
    for (const gate of run.gates) {
      const outcome = await this.evaluateGate(run, gate);
      run = this.store.load(run.sessionId) ?? run;
      run.gateResults = [...run.gateResults, outcome.result];
      if (outcome.result.status !== "passed") {
        allPassed = false;
        run.usage.gateFailures += 1;
        await this.captureRunEvidence(
          run,
          "gate_fail",
          outcome.result.outputExcerpt ?? "Verification gate failed",
          [
            {
              step: run.usage.roundsCompleted,
              kind: "gate_result",
              content: outcome.result.outputExcerpt ?? "Verification gate failed",
            },
          ]
        );
      }
      run.updatedAt = nowIso();
      this.store.save(run);
      if (outcome.needsOperator) {
        const blocked = transition(run, {
          type: "block",
          reason: "gate_needs_operator",
          at: nowIso(),
        });
        this.persistAndEmit(blocked, "PERSISTENT_GATE_FAILED", "block");
        return;
      }
    }

    run = this.store.load(run.sessionId) ?? run;
    if (allPassed) {
      const completed = transition(run, { type: "complete", at: nowIso() });
      this.persistAndEmit(completed, "PERSISTENT_COMPLETED", "allow");
      return;
    }

    const budgetHit = checkBudgets(run, Date.now());
    if (budgetHit) {
      this.finishBudget(run, budgetHit);
      return;
    }
    this.audit(run, "PERSISTENT_GATE_FAILED", "block", "Verification gate failed");
    this.emit(run);
    this.scheduleContinuation(run.sessionId);
  }

  private async evaluateGate(
    run: PersistentRun,
    gate: VerificationGate
  ): Promise<{
    result: PersistentRun["gateResults"][number];
    needsOperator: boolean;
  }> {
    const at = nowIso();
    const args = { command: gate.command, timeoutMs: gate.timeoutMs };
    const verdict = await this.services.policy.evaluate({
      agentId: GATE_AGENT_ID,
      sessionId: run.sessionId,
      toolName: "shell_exec",
      requiredCapability: "shell.localExec",
      args,
      backend: "local",
      regulatoryMode: this.services.getSettings().regulatory.enabled,
    });

    if (verdict.action === "block") {
      const code = verdict.blockedBy?.code ?? "POLICY_BLOCKED";
      const reason = verdict.blockedBy?.reason ?? "Gate blocked by policy";
      const failureClass = classifyFailure({ code, reason });
      const fallback = fallbackDirective(failureClass);
      this.audit(
        run,
        "FAILURE_CLASSIFIED",
        "block",
        formatFailureTelemetry(reason, failureClass)
      );
      return {
        needsOperator: true,
        result: {
          gateId: gate.id,
          round: run.usage.roundsCompleted,
          at,
          status: "blocked",
          outputExcerpt: `${reason} [${failureClass}; retryable=${fallback.retryable}; maxFallbacks=${fallback.maxFallbacks}]`,
          policyCode: code,
        },
      };
    }

    if (verdict.action === "require_approval") {
      const approved = await this.services.approvals.request({
        toolName: "shell_exec",
        args: verdict.args,
        summary: verdict.approval?.summary ?? `Approve persistent gate ${gate.id}`,
        riskLevel: verdict.approval?.riskLevel ?? "high",
        agentId: GATE_AGENT_ID,
        sessionId: run.sessionId,
        backend: "local",
        source: "persistent.gate",
      });
      if (!approved) {
        const failureClass = classifyFailure({
          code: "APPROVAL_DENIED",
          reason: "Operator denied persistent gate approval",
        });
        this.audit(
          run,
          "FAILURE_CLASSIFIED",
          "block",
          formatFailureTelemetry("Operator denied persistent gate approval", failureClass)
        );
        return {
          needsOperator: true,
          result: {
            gateId: gate.id,
            round: run.usage.roundsCompleted,
            at,
            status: "blocked",
            outputExcerpt: "Operator denied persistent gate approval",
            policyCode: "APPROVAL_REQUIRED",
          },
        };
      }
    }

    const proposal = createProposal({
      sessionId: run.sessionId,
      origin: GATE_AGENT_ID,
      toolName: "shell_exec",
      args: verdict.args,
    });
    this.services.verifier?.persistProposal(proposal);

    const exec = await this.services.localBackend.exec(gate.command, {
      timeoutMs: gate.timeoutMs,
    });
    const raw = `${exec.stdout}${exec.stderr ? `\n${exec.stderr}` : ""}`.trim();
    const redacted = await this.services.policy.redactOutput(
      {
        agentId: GATE_AGENT_ID,
        sessionId: run.sessionId,
        toolName: "shell_exec",
        requiredCapability: "shell.localExec",
        args,
        backend: "local",
        regulatoryMode: this.services.getSettings().regulatory.enabled,
      },
      raw
    );
    const excerpt = redacted.output.slice(0, 4000);
    const passed = exec.exitCode === 0;
    this.services.audit.append({
      sessionId: run.sessionId,
      agentId: GATE_AGENT_ID,
      toolName: "persistent.gate",
      hookId: "persistent",
      outcome: passed ? "allow" : "block",
      code: passed ? "PERSISTENT_GATE_PASSED" : "PERSISTENT_GATE_FAILED",
      reason: `${gate.id} exit ${exec.exitCode}`,
      evidenceSha256: proposal.argsSha256,
    });
    return {
      needsOperator: false,
      result: {
        gateId: gate.id,
        round: run.usage.roundsCompleted,
        at,
        status: passed ? "passed" : "failed",
        exitCode: exec.exitCode,
        outputExcerpt: excerpt,
      },
    };
  }

  private buildContinuationPrompt(run: PersistentRun): string {
    const failed = [...run.gateResults].reverse().find((gate) => gate.status !== "passed");
    const lines = [
      "Continue the persistent run until the completion contract is satisfied.",
      `Outcome: ${run.contract.outcome}`,
      `Verification: ${run.contract.verification}`,
      `Constraints: ${run.contract.constraints}`,
      `Boundaries: ${run.contract.boundaries}`,
      `Stop when: ${run.contract.stopWhen}`,
      "Call persistent_finish with a summary when the contract is met. Plain text does not complete the run.",
    ];
    if (run.pendingFinish) {
      lines.push(`Previous finish summary: ${run.pendingFinish.summary}`);
    }
    if (failed) {
      lines.push(
        `Last gate ${failed.gateId} ${failed.status}: ${failed.outputExcerpt}`
      );
    }
    return lines.join("\n");
  }

  private specialistServices(): SpecialistRunnerServices {
    return {
      workspaceRoot: this.services.workspaceRoot,
      parentPolicy: this.services.policy,
      localBackend: this.services.localBackend,
      memory: this.services.memory,
      skills: this.services.skills,
      getProvider: this.services.getProvider,
      getModel: this.services.getModel,
    };
  }

  private interruptWait(sessionId: string, reason: string): void {
    const pending = this.waits.get(sessionId);
    if (!pending) return;
    pending.handle.interrupt(reason);
  }

  private interruptAllWaits(reason: string): void {
    for (const sessionId of this.waits.keys()) {
      this.interruptWait(sessionId, reason);
    }
  }

  private async maybeCompact(run: PersistentRun): Promise<PersistentRun> {
    try {
      const turns = await this.services.memory.readTranscript(run.sessionId);
      if (!shouldCompactHistory(turns, run.compactionThresholdChars)) {
        return run;
      }
      const compacted = compactHistory({
        turns,
        contract: run.contract,
        gateResults: run.gateResults,
        ledger: run.ledger,
        taskLedger: run.taskLedger,
        checkpoints: run.checkpoints,
        recentTurns: COMPACTION_RECENT_TURNS,
      });
      if (!compacted.needed) return run;
      const redacted = await this.services.policy.redactOutput(
        {
          agentId: run.agentId,
          sessionId: run.sessionId,
          toolName: "persistent.compact",
          args: {},
          backend: "local",
          regulatoryMode: this.services.getSettings().regulatory.enabled,
        },
        compacted.summary
      );
      await this.services.memory.writeCompactionCheckpoint({
        version: 1,
        sessionId: run.sessionId,
        compactedThrough: compacted.compactedThrough,
        recentTurnCount: COMPACTION_RECENT_TURNS,
        summary: redacted.output,
        createdAt: nowIso(),
      });
      const current = this.store.load(run.sessionId) ?? run;
      current.compactionCount = (current.compactionCount ?? 0) + 1;
      current.updatedAt = nowIso();
      this.store.save(current);
      this.audit(current, "PERSISTENT_COMPACTED", "allow", "History compacted");
      this.emit(current);
      return current;
    } catch {
      return run;
    }
  }

  private applyPause(
    run: PersistentRun,
    reason: PersistentPauseReason,
    at: string
  ): PersistentRun {
    if (run.state !== "active") return run;
    this.interruptWait(run.sessionId, reason);
    const paused = transition(run, { type: "pause", reason, at });
    if (reason === "gateway_restarted") {
      const started = run.usage.activeSince ? Date.parse(run.usage.activeSince) : NaN;
      const ended = Date.parse(run.updatedAt);
      if (Number.isFinite(started) && Number.isFinite(ended)) {
        paused.usage.activeMs = run.usage.activeMs + Math.max(0, ended - started);
        paused.usage.activeSince = null;
      }
    }
    return paused;
  }

  private finishBudget(
    run: PersistentRun,
    reason: NonNullable<PersistentRun["budgetReason"]>
  ): void {
    const exceeded = transition(run, {
      type: "budget_exceeded",
      reason,
      at: nowIso(),
    });
    this.persistAndEmit(exceeded, "PERSISTENT_BUDGET_EXCEEDED", "block");
  }

  private async captureRunEvidence(
    run: PersistentRun,
    source: "gate_fail" | "persistent_run",
    summary: string,
    trajectoryExcerpts: CaptureFailureEvidenceInput["trajectoryExcerpts"]
  ): Promise<void> {
    if (!this.services.captureFailureEvidence) return;
    await this.services.captureFailureEvidence({
      source,
      sessionId: run.sessionId,
      runId: run.runId,
      agentId: run.agentId,
      failureClass: classifyFailure({ reason: summary, message: summary }),
      summary,
      toolName: source === "gate_fail" ? "persistent.gate" : "persistent",
      trajectoryExcerpts,
    });
  }

  private persistAndEmit(
    run: PersistentRun,
    code: string,
    outcome: "allow" | "block"
  ): void {
    this.store.save(run);
    this.audit(run, code, outcome, code);
    this.emit(run);
  }

  private emit(run: PersistentRun): void {
    this.services.broadcast("persistent.updated", { run });
  }

  private audit(
    run: PersistentRun,
    code: string,
    outcome: "allow" | "block",
    reason: string
  ): void {
    this.services.audit.append({
      sessionId: run.sessionId,
      agentId: run.agentId,
      toolName: "persistent",
      hookId: "persistent",
      outcome,
      code,
      reason,
    });
  }

  private requireRun(sessionId: string): PersistentRun {
    const run = this.store.load(sessionId);
    if (!run) throw new Error("No persistent run for this session.");
    if (!Array.isArray(run.checkpoints)) run.checkpoints = [];
    return run;
  }

  private captureRoundCheckpoint(run: PersistentRun): PersistentRun {
    if (this.closed) return run;
    const round = run.usage.roundsCompleted + 1;
    const existing = (run.checkpoints ?? []).find((item) => item.round === round);
    if (existing) return run;
    let captured;
    try {
      captured = this.services.snapshots.takeWorkspaceCheckpoint({
        sessionId: run.sessionId,
        agentId: run.agentId,
        label: `pre-round-${round}`,
      });
    } catch {
      return run;
    }
    if (this.closed) return run;
    const checkpoint: RoundCheckpoint = {
      round,
      snapshotId: captured.id,
      createdAt: captured.createdAt,
      filesCaptured: captured.filesCaptured,
      label: captured.label,
      gatePassCount: run.gateResults.filter((gate) => gate.status === "passed").length,
    };
    run.checkpoints = [...(run.checkpoints ?? []), checkpoint];
    run.updatedAt = nowIso();
    this.store.save(run);
    this.audit(
      run,
      "PERSISTENT_CHECKPOINT_CREATED",
      "allow",
      `Round ${round} checkpoint ${captured.id}`
    );
    this.emit(run);
    return run;
  }

  private resolveCheckpoint(
    run: PersistentRun,
    params: Record<string, unknown>
  ): RoundCheckpoint {
    const checkpoints = run.checkpoints ?? [];
    if (typeof params.snapshotId === "string" && params.snapshotId.trim()) {
      const found = checkpoints.find((item) => item.snapshotId === params.snapshotId);
      if (!found) throw new Error("Unknown checkpoint snapshotId.");
      return found;
    }
    const round =
      typeof params.round === "number" && Number.isFinite(params.round)
        ? Math.trunc(params.round)
        : NaN;
    if (!Number.isInteger(round) || round < 1) {
      throw new Error("round or snapshotId is required.");
    }
    const found = [...checkpoints].reverse().find((item) => item.round === round);
    if (!found) throw new Error(`No checkpoint recorded for round ${round}.`);
    return found;
  }

  private parsePlanUpdate(args: Record<string, unknown>): Omit<TaskLedgerUpdate, "at"> {
    const update: Omit<TaskLedgerUpdate, "at"> = {};
    if (typeof args.planSummary === "string") {
      update.planSummary = clipTaskText(args.planSummary, TASK_PLAN_SUMMARY_MAX);
    }
    if (args.steps !== undefined) {
      if (!Array.isArray(args.steps)) throw new Error("steps must be an array.");
      update.steps = args.steps as TaskLedgerUpdate["steps"];
    }
    if (typeof args.stepId === "string" && args.stepId.trim()) {
      update.steps = [
        ...(update.steps ?? []),
        {
          id: args.stepId.trim(),
          title: typeof args.title === "string" ? args.title : undefined,
          status: typeof args.status === "string" ? args.status : undefined,
          note: typeof args.note === "string" ? args.note : undefined,
          evidence: Array.isArray(args.evidence)
            ? (args.evidence as NonNullable<TaskLedgerUpdate["steps"]>[number]["evidence"])
            : undefined,
        },
      ];
    }
    if (update.planSummary === undefined && update.steps === undefined) {
      throw new Error("persistent_plan_update requires planSummary, steps, or stepId.");
    }
    return update;
  }

  private validateEvidence(
    run: PersistentRun,
    update: Omit<TaskLedgerUpdate, "at">
  ): void {
    for (const step of update.steps ?? []) {
      for (const link of step.evidence ?? []) {
        const kind = typeof link.kind === "string" ? link.kind : "";
        const ref = typeof link.ref === "string" ? link.ref.trim() : "";
        if (!ref) throw new Error("Evidence ref is required.");
        switch (kind) {
          case "snapshot": {
            const fileSnap = this.services.snapshots.getSnapshot(ref);
            const workspaceSnap = this.services.snapshots.getWorkspaceCheckpoint(ref);
            const roundSnap = (run.checkpoints ?? []).some((item) => item.snapshotId === ref);
            if (!fileSnap && !workspaceSnap && !roundSnap) {
              throw new Error(`Unknown snapshot evidence '${ref}'.`);
            }
            break;
          }
          case "gate": {
            const known =
              run.gates.some((gate) => gate.id === ref) ||
              run.gateResults.some((gate) => gate.gateId === ref);
            if (!known) throw new Error(`Unknown gate evidence '${ref}'.`);
            break;
          }
          case "ledger": {
            if (!run.ledger.entries.some((entry) => entry.key === ref)) {
              throw new Error(`Unknown ledger evidence '${ref}'.`);
            }
            break;
          }
          case "file": {
            if (ref.includes("..") || path.isAbsolute(ref)) {
              throw new Error("File evidence must be a workspace-relative path.");
            }
            const target = path.resolve(this.services.workspaceRoot, ref);
            if (typeof link.sha256 === "string" && link.sha256.trim() && fs.existsSync(target)) {
              const digest = crypto
                .createHash("sha256")
                .update(fs.readFileSync(target))
                .digest("hex");
              if (digest !== link.sha256.trim()) {
                throw new Error(`File evidence hash mismatch for '${ref}'.`);
              }
            }
            break;
          }
          case "audit":
          case "subagent":
            break;
          default:
            throw new Error(
              "Evidence kind must be audit, snapshot, gate, ledger, subagent, or file."
            );
        }
      }
    }
  }

  private async redactPlanArgs(
    run: PersistentRun,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const redacted = await this.services.policy.redactOutput(
      {
        agentId: run.agentId,
        sessionId: run.sessionId,
        toolName: "persistent_plan_update",
        args,
        backend: "local",
        regulatoryMode: this.services.getSettings().regulatory.enabled,
      },
      JSON.stringify(args)
    );
    try {
      const parsed = JSON.parse(redacted.output) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to the original args after clipping notes below.
    }
    return args;
  }

  private assertOperational(): void {
    if (this.services.isLockdownActive()) {
      throw new Error("INTEGRITY_LOCKDOWN: persistent start/resume is blocked.");
    }
    if (this.services.getSettings().regulatory.enabled) {
      throw new Error("Persistent runs are paused while Regulatory Mode is enabled.");
    }
  }

  private async redactSummary(
    run: PersistentRun,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    const redacted = await this.services.policy.redactOutput(
      {
        agentId: run.agentId,
        sessionId: run.sessionId,
        toolName,
        args,
        backend: "local",
        regulatoryMode: this.services.getSettings().regulatory.enabled,
      },
      JSON.stringify(args)
    );
    return summarizeArgs(args, () => redacted.output);
  }
}
