import fs from "node:fs/promises";
import path from "node:path";
import {
  DockerBackend,
  DockerBackendError,
  LocalBackend,
  type DockerBackendOptions,
  type ExecutionBackend,
} from "@vanta-prime/backends";
import type { MemoryStore } from "@vanta-prime/memory";
import type { AuditLog, PolicyEngine } from "@vanta-prime/policy";
import {
  agentContextFromProfile,
  systemAgentContext,
  type AgentContext,
} from "@vanta-prime/runtime";
import {
  SlotQueue,
  SubagentRunStore,
  assertSubagentDepth,
  checkSubagentBudget,
  emptySubagentUsage,
  intersectSubagentCapabilities,
  intersectSubagentTools,
  isTerminalSubagentState,
  newSubagentId,
  remainingSubagentWallClockMs,
  resolveConcurrencySlots,
  resolveSubagentBudget,
  toolsRequireDocker,
  SUBAGENT_NAME_MAX,
  SUBAGENT_PROMPT_MAX,
  SUBAGENT_ROLE_MAX,
  SUBAGENT_SUMMARY_MAX,
  type BudgetProfile,
  type SubagentIsolation,
  type SubagentRunRecord,
  type SubagentSpec,
} from "@vanta-prime/persistent";
import {
  AgentRuntime,
  type LlmProvider,
  type RegisteredTool,
} from "@vanta-prime/runtime";
import type { SkillRegistry } from "@vanta-prime/skills";
import type { EvidenceRecord, Verifier } from "@vanta-prime/verify";
import type { CaptureFailureEvidenceInput } from "../evidenceCapture.js";
import type { ApprovalBroker } from "../approvals.js";
import { approvalBackendForRequest } from "../approvals.js";
import {
  createSubagentPolicy,
  enabledParentCapabilities,
  parentToolNames,
} from "./policy.js";
import { registerSubagentTools, wrapUntrustedSubagentOutput } from "./tools.js";

export interface GeneralSubagentPublicRecord {
  id: string;
  name: string;
  role: string;
  status: SubagentRunRecord["state"];
  isolation: SubagentIsolation;
  backend: "local" | "docker";
  capabilities: string[];
  allowedTools: string[];
  budget: SubagentRunRecord["budget"];
  usage: SubagentRunRecord["usage"];
  parentSessionId: string;
  parentRunId?: string;
  containerId?: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  killedAt?: string;
  summary?: string;
  error?: string;
  killReason?: string;
  task: string;
  kind: "general";
}

interface LiveSubagent {
  record: SubagentRunRecord;
  abort: AbortController;
  backend?: ExecutionBackend;
  completion: Promise<SubagentRunRecord>;
  parentContext?: AgentContext;
}

export interface GeneralSubagentManagerOptions {
  workspaceRoot: string;
  policy: PolicyEngine;
  audit: AuditLog;
  parentRuntime: AgentRuntime;
  memory: MemoryStore;
  skills: SkillRegistry;
  localBackend: LocalBackend;
  approvals: ApprovalBroker;
  verifier?: Verifier;
  captureFailureEvidence?: (
    input: CaptureFailureEvidenceInput
  ) => Promise<EvidenceRecord>;
  docker?: DockerBackendOptions;
  getProvider: () => LlmProvider;
  getModel: () => string;
  isLockdownActive: () => boolean;
  broadcast: (event: string, params: Record<string, unknown>) => void;
  getConcurrencySlots?: () => number;
  chargeParent?: (input: {
    parentRunId: string;
    tokens: number;
    activeMs: number;
  }) => void;
}

function nowIso(): string {
  return new Date().toISOString();
}

function asIsolation(value: unknown): SubagentIsolation {
  if (value === "docker" || value === "in-process-restricted") return value;
  return "in-process-restricted";
}

export function isGeneralizedSpawnParams(params: Record<string, unknown>): boolean {
  return (
    typeof params.prompt === "string" ||
    Array.isArray(params.allowedCapabilities) ||
    Array.isArray(params.allowedTools) ||
    params.isolation === "docker" ||
    params.isolation === "in-process-restricted" ||
    (params.budget !== undefined && typeof params.budget === "object")
  );
}

export class GeneralSubagentManager {
  private readonly store: SubagentRunStore;
  private readonly live = new Map<string, LiveSubagent>();
  private queue: SlotQueue;
  private slots: number;

  constructor(private readonly options: GeneralSubagentManagerOptions) {
    this.store = new SubagentRunStore(options.workspaceRoot);
    this.slots = options.getConcurrencySlots?.() ?? resolveConcurrencySlots("local");
    this.queue = new SlotQueue({ slots: this.slots });
  }

  private async captureFailure(record: SubagentRunRecord): Promise<void> {
    if (!this.options.captureFailureEvidence) return;
    await this.options.captureFailureEvidence({
      source: "subagent_fail",
      sessionId: record.parentSessionId,
      runId: record.id,
      agentId: "subagent",
      summary: record.error ?? record.summary ?? "Subagent failed.",
      toolName: "subagent.spawn",
      trajectoryExcerpts: [
        {
          step: 1,
          kind: "tool_error",
          content: record.error ?? record.summary ?? "Subagent failed.",
        },
      ],
    });
  }

  recoverOnBoot(): void {
    for (const record of this.store.listActive()) {
      const killed: SubagentRunRecord = {
        ...record,
        state: "killed",
        killReason: "gateway_restarted",
        endedAt: nowIso(),
        error: "gateway_restarted",
      };
      this.store.save(killed);
      this.options.audit.append({
        sessionId: record.parentSessionId,
        agentId: "gateway",
        toolName: "subagent.kill",
        hookId: "subagent",
        outcome: "allow",
        code: "SUBAGENT_KILLED_RESTART",
        reason: "gateway_restarted",
      });
      this.emit(killed);
    }
  }

  list(): GeneralSubagentPublicRecord[] {
    return this.store.listAll().map((record) => this.toPublic(record));
  }

  status(id: string): GeneralSubagentPublicRecord | null {
    const live = this.live.get(id)?.record;
    const record = live ?? this.store.load(id);
    return record ? this.toPublic(record) : null;
  }

  toPublic(record: SubagentRunRecord): GeneralSubagentPublicRecord {
    return {
      id: record.id,
      name: record.name,
      role: record.role,
      status: record.state,
      isolation: record.isolation,
      backend: record.isolation === "docker" ? "docker" : "local",
      capabilities: record.allowedCapabilities,
      allowedTools: record.allowedTools,
      budget: record.budget,
      usage: record.usage,
      parentSessionId: record.parentSessionId,
      parentRunId: record.parentRunId,
      containerId: record.containerId,
      createdAt: record.createdAt,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      killedAt: record.state === "killed" ? record.endedAt : undefined,
      summary: record.summary,
      error: record.error,
      killReason: record.killReason,
      task: record.prompt,
      kind: "general",
    };
  }

  parseSpec(params: Record<string, unknown>, origin: string): SubagentSpec {
    assertSubagentDepth(origin, params.depth);
    const prompt =
      typeof params.prompt === "string"
        ? params.prompt.trim()
        : typeof params.task === "string"
          ? params.task.trim()
          : "";
    if (!prompt) throw new Error("prompt is required.");
    const parentSessionId =
      typeof params.parentSessionId === "string" && params.parentSessionId.trim()
        ? params.parentSessionId.trim()
        : typeof params.sessionId === "string" && params.sessionId.trim()
          ? params.sessionId.trim()
          : "gateway";
    const name =
      typeof params.name === "string" && params.name.trim()
        ? params.name.trim().slice(0, SUBAGENT_NAME_MAX)
        : typeof params.role === "string" && params.role.trim()
          ? params.role.trim().slice(0, SUBAGENT_NAME_MAX)
          : "worker";
    const role =
      typeof params.role === "string" && params.role.trim()
        ? params.role.trim().slice(0, SUBAGENT_ROLE_MAX)
        : name;
    return {
      name,
      role,
      parentSessionId,
      parentRunId:
        typeof params.parentRunId === "string" ? params.parentRunId : undefined,
      prompt: prompt.slice(0, SUBAGENT_PROMPT_MAX),
      allowedCapabilities: Array.isArray(params.allowedCapabilities)
        ? params.allowedCapabilities.filter((item): item is string => typeof item === "string")
        : ["filesystem.readWorkspace"],
      allowedTools: Array.isArray(params.allowedTools)
        ? params.allowedTools.filter((item): item is string => typeof item === "string")
        : ["fs_read"],
      isolation: asIsolation(params.isolation),
      budget: resolveSubagentBudget(params.budget),
      origin,
    };
  }

  async spawn(
    params: Record<string, unknown>,
    origin: string,
    opts: { wait?: boolean; parentContext?: AgentContext } = {}
  ): Promise<{ spawned: boolean; record: SubagentRunRecord; output?: string }> {
    if (this.options.isLockdownActive()) {
      throw new Error("INTEGRITY_LOCKDOWN: subagent.spawn refused.");
    }
    this.refreshSlots();
    const spec = this.parseSpec(params, origin);
    const parentContext = opts.parentContext;
    const parentEnabled = parentContext?.isolate
      ? enabledParentCapabilities(this.options.policy.getSettings()).filter(
          (key) => parentContext.profile.capabilities[key]?.enabled === true
        )
      : enabledParentCapabilities(this.options.policy.getSettings());
    const caps = intersectSubagentCapabilities(parentEnabled, spec.allowedCapabilities);
    const parentTools = parentToolNames(
      this.options.parentRuntime.listRegisteredTools() as RegisteredTool[],
      parentEnabled
    );
    const tools = intersectSubagentTools({
      parentTools,
      requested: spec.allowedTools,
      allowedCapabilities: caps.allowed,
      isolation: spec.isolation,
    });
    if (toolsRequireDocker(tools.allowed) && spec.isolation !== "docker") {
      throw new Error(
        "Shell or mutating tools require isolation 'docker'."
      );
    }

    if (spec.isolation === "docker" && !parentEnabled.includes("backends.docker")) {
      throw new Error("Docker isolation requires the parent backends.docker capability.");
    }

    if (spec.isolation === "docker") {
      const probe = new DockerBackend(this.options.docker ?? {});
      const probePath = path.resolve(
        this.options.workspaceRoot,
        "subagents",
        "probe",
        "workspace"
      );
      try {
        await probe.init(probePath);
      } catch (err: unknown) {
        const code =
          err instanceof DockerBackendError ? err.code : "DOCKER_ISOLATION_FAILED";
        const detail = err instanceof Error ? err.message : "Docker isolation failed";
        throw new Error(detail.includes(code) ? detail : `${code}: ${detail}`);
      } finally {
        await probe.teardown().catch(() => undefined);
      }
    }

    const createdAt = nowIso();
    const record: SubagentRunRecord = {
      version: 1,
      id: newSubagentId(),
      name: spec.name,
      role: spec.role,
      parentSessionId: spec.parentSessionId,
      parentRunId: spec.parentRunId,
      prompt: spec.prompt,
      allowedCapabilities: caps.allowed,
      allowedTools: tools.allowed,
      isolation: spec.isolation,
      budget: spec.budget,
      state: "queued",
      usage: emptySubagentUsage(),
      createdAt,
      origin: "subagent",
      depth: 1,
    };
    this.store.save(record);
    this.options.audit.append({
      sessionId: record.parentSessionId,
      agentId: origin,
      toolName: "subagent.spawn",
      hookId: "subagent",
      outcome: "allow",
      code: "SUBAGENT_SPAWNED",
      reason: JSON.stringify({
        id: record.id,
        capabilities: record.allowedCapabilities,
        tools: record.allowedTools,
        strippedCapabilities: caps.stripped,
        strippedTools: tools.stripped,
      }),
    });
    this.emit(record);

    const abort = new AbortController();
    const live: LiveSubagent = {
      record,
      abort,
      completion: Promise.resolve(record),
      parentContext: parentContext?.isolate ? parentContext : undefined,
    };
    this.live.set(record.id, live);

    const completion = this.queue.run(
      () => this.execute(live),
      abort.signal
    );
    live.completion = completion;

    if (opts.wait === false) {
      void completion.catch(() => undefined);
      return { spawned: true, record: this.live.get(record.id)?.record ?? record };
    }
    try {
      const finished = await completion;
      const redacted = await this.redact(finished);
      return { spawned: true, record: finished, output: redacted };
    } catch (err: unknown) {
      const stored = this.store.load(record.id);
      if (stored) {
        const redacted = await this.redact(stored);
        return { spawned: true, record: stored, output: redacted };
      }
      throw err;
    }
  }

  async kill(
    id: string,
    reason: string,
    origin = "operator",
    auditCode = "SUBAGENT_KILLED"
  ): Promise<{ killed: boolean; record?: GeneralSubagentPublicRecord; reason?: string }> {
    const live = this.live.get(id);
    const stored = live?.record ?? this.store.load(id);
    if (!stored) {
      return { killed: false, reason: `Unknown subagent: ${id}` };
    }
    if (isTerminalSubagentState(stored.state) && stored.state === "killed") {
      return { killed: true, record: this.toPublic(stored) };
    }
    if (live) {
      if (!live.abort.signal.aborted) live.abort.abort();
      if (live.backend) {
        try {
          await live.backend.teardown();
        } catch {
          // Kill switch still records the abort even if teardown is noisy.
        }
      }
    }
    const killed: SubagentRunRecord = {
      ...stored,
      state: "killed",
      killReason: reason,
      endedAt: nowIso(),
      error: reason,
    };
    this.store.save(killed);
    if (live) live.record = killed;
    this.live.delete(id);
    this.options.audit.append({
      sessionId: stored.parentSessionId,
      agentId: origin,
      toolName: "subagent.kill",
      hookId: "subagent",
      outcome: "allow",
      code: auditCode,
      reason,
    });
    this.emit(killed);
    return { killed: true, record: this.toPublic(killed) };
  }

  async killAll(
    reason: string,
    origin = "operator",
    auditCode = "SUBAGENT_KILLED"
  ): Promise<{ killed: string[] }> {
    const ids = [
      ...new Set([
        ...this.live.keys(),
        ...this.store.listActive().map((record) => record.id),
      ]),
    ];
    const killed: string[] = [];
    for (const id of ids) {
      const result = await this.kill(id, reason, origin, auditCode);
      if (result.killed) killed.push(id);
    }
    this.queue.abortQueued();
    return { killed };
  }

  async killForSession(sessionId: string, reason: string): Promise<void> {
    const ids = this.store
      .listActive()
      .filter((record) => record.parentSessionId === sessionId)
      .map((record) => record.id);
    for (const id of ids) {
      await this.kill(id, reason, "gateway");
    }
  }

  async close(): Promise<void> {
    await this.killAll("gateway_restarted", "gateway", "SUBAGENT_KILLED_RESTART");
  }

  maxConcurrent(): number {
    return this.queue.maxConcurrent;
  }

  private refreshSlots(): void {
    const next = this.options.getConcurrencySlots?.() ?? this.slots;
    if (next !== this.slots) {
      this.slots = next;
      this.queue = new SlotQueue({ slots: next });
    }
  }

  private emit(record: SubagentRunRecord): void {
    this.options.broadcast("subagent.updated", { subagent: this.toPublic(record) });
  }

  private persist(record: SubagentRunRecord): void {
    this.store.save(record);
    const live = this.live.get(record.id);
    if (live) live.record = record;
    this.emit(record);
  }

  private async redact(record: SubagentRunRecord): Promise<string> {
    const payload = wrapUntrustedSubagentOutput({
      id: record.id,
      role: record.role,
      status: record.state,
      summary: record.summary ?? "",
      error: record.error,
      usage: record.usage,
    });
    const redacted = await this.options.policy.redactOutput(
      {
        agentId: `subagent:${record.id}`,
        sessionId: record.parentSessionId,
        toolName: "subagent.spawn",
        args: { id: record.id },
        backend: record.isolation === "docker" ? "docker" : "local",
        regulatoryMode: this.options.policy.getSettings().regulatory.enabled,
      },
      payload
    );
    return redacted.output;
  }

  private async execute(live: LiveSubagent): Promise<SubagentRunRecord> {
    let record = live.record;
    if (live.abort.signal.aborted || record.state === "killed") {
      return this.store.load(record.id) ?? record;
    }

    const startedAt = nowIso();
    record = {
      ...record,
      state: "running",
      startedAt,
    };
    this.persist(record);

    const workspacePath =
      record.isolation === "docker"
        ? path.resolve(this.options.workspaceRoot, "subagents", record.id, "workspace")
        : this.options.workspaceRoot;
    await fs.mkdir(workspacePath, { recursive: true });

    let backend: ExecutionBackend = this.options.localBackend;
    if (record.isolation === "docker") {
      const docker = new DockerBackend(this.options.docker ?? {});
      try {
        await docker.init(workspacePath);
      } catch (err: unknown) {
        const code =
          err instanceof DockerBackendError ? err.code : "DOCKER_ISOLATION_FAILED";
        const detail = err instanceof Error ? err.message : "Docker isolation failed";
        record = {
          ...record,
          state: "failed",
          endedAt: nowIso(),
          error: detail.includes(code) ? detail : `${code}: ${detail}`,
        };
        this.persist(record);
        this.live.delete(record.id);
        await this.captureFailure(record);
        return record;
      }
      backend = docker;
      live.backend = docker;
      record = { ...record, containerId: docker.id };
      this.persist(record);
    } else {
      live.backend = backend;
    }

    const childPolicy = createSubagentPolicy(
      this.options.policy,
      record.allowedCapabilities,
      record.allowedTools,
      live.parentContext?.isolate ? live.parentContext.profile.capabilities : undefined
    );
    const runtime = new AgentRuntime({
      workspaceRoot: this.options.workspaceRoot,
      model: this.options.getModel(),
      provider: this.options.getProvider(),
      policy: childPolicy,
      maxToolIterations: record.budget.maxRounds,
      maxTokens: record.budget.maxTotalTokens,
      backend: record.isolation === "docker" ? "docker" : "local",
      verifier: this.options.verifier,
      confinedShellBackend: false,
    });
    registerSubagentTools({
      runtime,
      workspaceRoot: this.options.workspaceRoot,
      backend,
      memory: this.options.memory,
      skills: this.options.skills,
      policy: childPolicy,
      allowedTools: new Set(record.allowedTools),
      onToolCall: () => {
        const current = this.live.get(record.id)?.record ?? record;
        current.usage.toolCalls += 1;
        this.persist(current);
      },
    });

    const timeout = setTimeout(() => {
      if (!live.abort.signal.aborted) live.abort.abort();
    }, record.budget.maxWallClockMs);
    timeout.unref?.();

    const startedMs = Date.now();
    try {
      const turn = await runtime.runTurn({
        sessionId: `${record.parentSessionId}:${record.id}`,
        agentContext: live.parentContext
          ? agentContextFromProfile({
              profile: {
                ...live.parentContext.profile,
                id: `subagent:${record.id}`,
                workspaceRoot: live.parentContext.workspaceRoot,
                skills: [...live.parentContext.allowedSkills],
                capabilities: Object.fromEntries(
                  Object.entries(live.parentContext.profile.capabilities).map(
                    ([key, grant]) => {
                      const globalApproval =
                        this.options.policy.getSettings().capabilities[
                          key as keyof typeof live.parentContext.profile.capabilities
                        ]?.approval;
                      const approval =
                        grant.approval === "ask" || globalApproval === "ask"
                          ? "ask"
                          : grant.approval;
                      return [
                        key,
                        {
                          ...grant,
                          enabled:
                            grant.enabled && record.allowedCapabilities.includes(key),
                          approval,
                        },
                      ];
                    }
                  )
                ) as typeof live.parentContext.profile.capabilities,
              },
              backendWorkspaceRoot: this.options.workspaceRoot,
              peerWorkspaceRoots: live.parentContext.peerWorkspaceRoots,
              isolate: true,
            })
          : systemAgentContext({
              agentId: `subagent:${record.id}`,
              workspaceRoot: this.options.workspaceRoot,
              settings: childPolicy.getSettings(),
            }),
        userPrompt: [
          "You are a bounded subagent.",
          "Use only the tools provided. Do not spawn subagents or start persistent runs.",
          "Return a concise summary of findings.",
          `Role: ${record.role}`,
          `Task: ${record.prompt}`,
        ].join("\n"),
        settings: childPolicy.getSettings(),
        origin: "subagent",
        signal: live.abort.signal,
        deadlineAt: Date.now() + remainingSubagentWallClockMs(record, Date.now()),
        omitTools: [
          "subagent_spawn",
          "persistent_finish",
          "persistent_pause",
          "persistent_status",
          "persistent_wait",
          "persistent_consult_specialists",
          "persistent_plan_update",
        ],
        requestApproval: (req) =>
          this.options.approvals.request({
            ...req,
            agentId: `subagent:${record.id}`,
            sessionId: record.parentSessionId,
            backend: approvalBackendForRequest(req.toolName, req.args),
            source: "subagent.spawn",
            signal: live.abort.signal,
          }),
      });

      const latest = this.store.load(record.id) ?? record;
      if (latest.state === "killed" || live.abort.signal.aborted) {
        if (latest.state !== "killed") {
          latest.state = "killed";
          latest.killReason = latest.killReason ?? "aborted";
          latest.endedAt = latest.endedAt ?? nowIso();
          this.store.save(latest);
        }
        return latest;
      }

      const tokens =
        turn.usage?.totalTokens ?? Math.max(1, Math.ceil((turn.output || "").length / 2));
      latest.usage.rounds += 1;
      latest.usage.tokens += tokens;
      latest.usage.activeMs += Math.max(0, Date.now() - startedMs);
      if (record.parentRunId) {
        this.options.chargeParent?.({
          parentRunId: record.parentRunId,
          tokens,
          activeMs: latest.usage.activeMs,
        });
      }

      const budgetHit = checkSubagentBudget(latest.budget, latest.usage);
      const aborted = Boolean(turn.cancelled || live.abort.signal.aborted);
      if (aborted) {
        latest.state = budgetHit ? "budget_exceeded" : "killed";
        latest.killReason = budgetHit ?? "aborted";
        latest.error = latest.killReason;
      } else if (budgetHit) {
        latest.state = "budget_exceeded";
        latest.error = budgetHit;
      } else {
        latest.state = "completed";
      }
      latest.summary = (turn.output || "").slice(0, SUBAGENT_SUMMARY_MAX);
      latest.endedAt = nowIso();
      this.persist(latest);
      this.options.audit.append({
        sessionId: latest.parentSessionId,
        agentId: `subagent:${latest.id}`,
        toolName: "subagent.spawn",
        hookId: "subagent",
        outcome: latest.state === "completed" ? "allow" : "block",
        code:
          latest.state === "completed"
            ? "SUBAGENT_COMPLETED"
            : latest.state === "budget_exceeded"
              ? "SUBAGENT_BUDGET_EXCEEDED"
              : "SUBAGENT_KILLED",
        reason: latest.summary ?? latest.error ?? latest.state,
      });
      return latest;
    } catch (err: unknown) {
      const latest = this.store.load(record.id) ?? record;
      if (latest.state === "killed") return latest;
      const aborted =
        live.abort.signal.aborted ||
        (err instanceof Error && err.name === "AbortError");
      latest.usage.activeMs += Math.max(0, Date.now() - startedMs);
      latest.state = aborted ? "killed" : "failed";
      latest.error = aborted
        ? latest.killReason ?? "aborted"
        : err instanceof Error
          ? err.message
          : "Subagent failed.";
      latest.endedAt = nowIso();
      this.persist(latest);
      if (latest.state === "failed") {
        await this.captureFailure(latest);
      }
      return latest;
    } finally {
      clearTimeout(timeout);
      if (record.isolation === "docker" && live.backend) {
        await live.backend.teardown().catch(() => undefined);
      }
      this.live.delete(record.id);
    }
  }
}

export function resolveGatewaySubagentSlots(
  profile: BudgetProfile | undefined
): number {
  return resolveConcurrencySlots(profile ?? "local");
}
