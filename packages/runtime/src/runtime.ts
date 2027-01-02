import fs from "node:fs/promises";
import path from "node:path";
import {
  AGENT_SHELL_SANDBOX_REQUIRED,
  assertAgentSkill,
  assertAgentWorkspacePath,
  evaluateAgentCapability,
  evaluateAgentRelayedCapability,
  isAgentError,
} from "@vanta-prime/agents";
import {
  isChannelOrigin,
  type CapabilityKey,
  type PolicyEngine,
  type PolicyVerdict,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import type { AgentContext } from "./agentContext.js";
import type { ValidatedSourceRegistry } from "@vanta-prime/sources";
import {
  DEFAULT_HISTORY_BUDGET,
  selectHistoryTurns,
  wrapQuotedMemory,
  type HistoryBudget,
  type HistoryTurn,
} from "@vanta-prime/memory";
import { createSelfModifyTicket } from "@vanta-prime/policy";
import {
  FallbackTracker,
  classifyFailure,
  createProposal,
  fallbackDirective,
  formatFailureTelemetry,
  isNonWideningFailure,
  restoreSnapshot,
  type FailureClass,
  type FallbackDirective,
  type Proposal,
  type SnapshotStore,
  type ToolVerificationContext,
  type VerificationVerdict,
  type Verifier,
} from "@vanta-prime/verify";
import {
  formatImageAuditSummary,
  type ChatContentPart,
  type ChatMessage,
  type ExecutionBackendName,
  type LlmCompletionResponse,
  type LlmProvider,
  type RegisteredTool,
  type TokenUsage,
  type ToolCall,
  type ToolExecutionContext,
} from "./types.js";
import {
  evaluateSkillAllowedTools,
  SKILL_TOOL_NOT_ALLOWED,
  type ActiveSkillConstraint,
} from "./skillTools.js";
import {
  ABSTAIN_TEXT,
  RegulatoryPipeline,
  type CitationsManifest,
  type RegulatoryPipelineConfig,
} from "./regulatory/pipeline.js";

export interface SkillSummaryLike {
  name: string;
  description: string;
  allowedTools?: string[];
  vanta?: {
    regulatory?: string;
    requestedCapabilities?: string[];
    agentScope?: string | string[];
  };
}

export interface SkillProvider {
  listSummaries(): SkillSummaryLike[];
}

export interface MemoryProvider {
  readMemory?(): Promise<string> | string;
  appendTurn?(record: {
    routine?: boolean;
    cancelled?: boolean;
    runId?: string;
    trace?: string[];
    sessionId: string;
    agentId: string;
    role: "user" | "assistant" | "tool";
    content: string;
    timestamp: string;
  }): Promise<void>;
  readTranscript?(sessionId: string): Promise<HistoryTurn[]> | HistoryTurn[];
  loadHistory?(
    sessionId: string,
    budget?: Partial<HistoryBudget>,
    currentUserMessage?: string
  ): Promise<Array<{ role: "user" | "assistant"; content: string }>> | Array<{
    role: "user" | "assistant";
    content: string;
  }>;
  readSessionTurns?(
    sessionId: string,
    opts?: { limit?: number; maxChars?: number }
  ): Promise<HistoryTurn[]> | HistoryTurn[];
}

export interface RuntimeConfig {
  workspaceRoot: string;
  model: string;
  maxToolIterations?: number;
  provider: LlmProvider;
  policy: PolicyEngine;
  skills?: SkillProvider;
  memory?: MemoryProvider;
  registry?: ValidatedSourceRegistry;
  regulatory?: Omit<
    RegulatoryPipelineConfig,
    "registry" | "provider" | "model"
  >;
  /** Default `max_tokens` forwarded to the provider when a request omits it. */
  maxTokens?: number;
  /** Independent verification gate. When omitted, the tool loop skips verification. */
  verifier?: Verifier;
  /** Maximum repair attempts after VERIFY_FAIL. Default 2. */
  maxVerificationRepairs?: number;
  onVerificationEvent?: (event: VerificationEvent) => void;
  onPostCheckFailure?: (event: PostCheckFailureEvent) => void;
  /** Content-addressed snapshot store used for post-check rollback. */
  snapshots?: SnapshotStore;
  /** Bounded prior-turn window loaded into the model on later turns. */
  historyBudget?: Partial<HistoryBudget>;
  /**
   * Default execution backend for policy evaluation and verification.
   * Tools may override this. Unspecified values resolve to `"local"`.
   */
  backend?: ExecutionBackendName;
  /**
   * Optional integrity gate. Invoked before a turn starts and immediately
   * before write-class tools execute. Throw or reject to fail closed.
   */
  integrityGuard?: IntegrityGuard;
  /**
   * True only when shell execution is confined to the active workspace by a
   * sandbox or container backend. Isolated agents cannot use an unsandboxed
   * host shell.
   */
  confinedShellBackend?: boolean;
}

export const WRITE_CLASS_TOOLS = new Set([
  "fs_write",
  "file_write",
  "fs_delete",
  "skill_write",
  "memory_write",
  "shell_exec",
  "snapshot_restore",
  "cron_create",
  "cron_delete",
  "subagent_spawn",
]);

export interface IntegrityGuard {
  /** Called before a new turn and before write-class tool execution. */
  assertReady(context: {
    phase: "turn" | "write";
    toolName?: string;
    sessionId: string;
  }): Promise<void> | void;
}

export function isWriteClassTool(toolName: string): boolean {
  return WRITE_CLASS_TOOLS.has(toolName);
}

/** Every capability a tool declares, without duplicates. */
export function toolCapabilities(
  tool: Pick<RegisteredTool, "requiredCapability" | "requiredCapabilities">
): CapabilityKey[] {
  const all = new Set<CapabilityKey>();
  if (tool.requiredCapability) all.add(tool.requiredCapability);
  for (const capability of tool.requiredCapabilities ?? []) all.add(capability);
  return [...all];
}

const IDEMPOTENT_TOOL_NAMES = new Set([
  "fs_read",
  "file_read",
  "fs_list",
  "fs_search",
  "memory_search",
  "skill_list",
  "skill_load",
  "skill_resource_read",
  "web_fetch",
  "browser_page_text",
  "improve_lessons_suggest",
  "persistent_status",
]);

const READ_ONLY_CAPABILITIES = new Set<CapabilityKey>([
  "filesystem.readWorkspace",
  "network.outboundHttp",
  "browser.automation",
]);

/** Whether a blind retry after a timeout is safe. Unknown tools are not. */
export function isIdempotentTool(
  tool: Pick<
    RegisteredTool,
    "name" | "idempotent" | "askOnly" | "requiredCapability" | "requiredCapabilities"
  >
): boolean {
  if (typeof tool.idempotent === "boolean") return tool.idempotent;
  if (tool.askOnly || isWriteClassTool(tool.name)) return false;
  const capabilities = toolCapabilities(tool);
  if (IDEMPOTENT_TOOL_NAMES.has(tool.name)) {
    return capabilities.every((capability) => READ_ONLY_CAPABILITIES.has(capability));
  }
  return (
    capabilities.length > 0 &&
    capabilities.every((capability) => capability === "filesystem.readWorkspace")
  );
}

function copyArgs(args: Record<string, unknown>): Record<string, unknown> {
  try {
    return structuredClone(args);
  } catch {
    return { ...args };
  }
}

interface AgentBlock {
  code: string;
  reason: string;
}

export function resolveExecutionBackend(
  tool: Pick<RegisteredTool, "backend" | "resolveBackend">,
  args: Record<string, unknown>,
  runtimeBackend?: ExecutionBackendName
): ExecutionBackendName {
  const resolved = tool.resolveBackend?.(args);
  if (resolved === "local" || resolved === "docker" || resolved === "ssh") {
    return resolved;
  }
  if (tool.backend === "local" || tool.backend === "docker" || tool.backend === "ssh") {
    return tool.backend;
  }
  if (
    runtimeBackend === "local" ||
    runtimeBackend === "docker" ||
    runtimeBackend === "ssh"
  ) {
    return runtimeBackend;
  }
  return "local";
}

export type VerificationEventStatus =
  | "pass"
  | "fail"
  | "repaired"
  | "exhausted"
  | "post_check_fail";

export interface VerificationEvent {
  sessionId: string;
  proposalId: string;
  parentProposalId?: string;
  toolName: string;
  status: VerificationEventStatus;
  reasons: string[];
  evidenceSha256: string;
  failureClass?: FailureClass;
  fallback?: FallbackDirective;
}

export interface VerificationSummary {
  proposalId: string;
  parentProposalId?: string;
  toolName: string;
  status: VerificationEventStatus;
  reasons: string[];
  evidenceSha256: string;
  failureClass?: FailureClass;
  fallback?: FallbackDirective;
}

export interface PostCheckFailureEvent {
  sessionId: string;
  proposalId: string;
  toolName: string;
  reason: string;
  evidenceSha256: string;
  failureClass?: FailureClass;
  fallback?: FallbackDirective;
}

export interface BlockedTool {
  toolName: string;
  code: string;
  reason: string;
  failureClass?: FailureClass;
  fallback?: FallbackDirective;
}

export interface ToolError {
  toolName: string;
  message: string;
  failureClass?: FailureClass;
  fallback?: FallbackDirective;
}

export type TurnStopReason =
  | "end_turn"
  | "cancelled"
  | "iteration_limit"
  | "completed"
  | "max_iterations"
  | "aborted"
  | "deadline"
  | "provider_error";

export interface RunTurnResult {
  output: string;
  regulatoryPassed?: boolean;
  blockedTools: BlockedTool[];
  /** Redacted tool execution failures observed during the turn. */
  toolErrors?: ToolError[];
  manifest?: CitationsManifest;
  /** True when the turn stopped because its AbortSignal fired. */
  cancelled?: boolean;
  stopReason?: TurnStopReason;
  /** Present when the tool loop exhausted `maxToolIterations` without a final text response. */
  code?: "ITERATION_LIMIT";
  iterationLimitReached?: boolean;
  /** Aggregated provider token usage across every completion in the turn. */
  usage?: TokenUsage & { estimated?: boolean };
  /** Wall-clock duration of the turn in milliseconds. */
  durationMs?: number;
  /** Verification outcomes recorded while a Verifier is configured. */
  verifications?: VerificationSummary[];
}

export const CANCELLED_TURN_OUTPUT = "Turn cancelled.";
export const ITERATION_LIMIT_TURN_OUTPUT =
  "The turn stopped after reaching the maximum number of tool iterations without a final response.";

export interface RunTurnParams {
  chatRun?: {
    runId: string;
    routine: boolean;
    trace: string[];
    approval: (tool: string, approved: boolean) => void;
    partial: () => string;
  };
  botId?: string;
  sessionId: string;
  agentContext: AgentContext;
  userPrompt: string;
  /** Optional multimodal parts for the current user turn. Image payloads are not persisted. */
  userParts?: ChatContentPart[];
  settings: VantaSecuritySettings;
  /** Source label for nested approvals requested inside tool execution. */
  approvalSource?: string;
  /**
   * Resolves human-in-the-loop approvals for enabled capabilities whose
   * approval mode is "ask". Without a callback, such calls are reported to
   * the model as pending approval instead of executing.
   */
  requestApproval?: (approval: {
    toolName: string;
    args: Record<string, unknown>;
    summary: string;
    riskLevel: "medium" | "high";
    signal?: AbortSignal;
  }) => Promise<boolean>;
  /** AbortSignal for this turn. Aborting it stops provider, tool, and approval waits. */
  signal?: AbortSignal;
  /** Optional origin label for the turn (for example a persistent continuation). */
  origin?: string;
  /** Absolute epoch-ms deadline. The turn stops before the next provider or tool call. */
  deadlineAt?: number;
  /** Extra tools visible only for this turn. */
  extraTools?: RegisteredTool[];
  /** Tool names hidden from this turn. Used to keep cron and subagent turns from seeing control tools. */
  omitTools?: string[];
  turnHooks?: TurnHooks;
  /** Optional live text callback invoked as the provider streams content deltas. */
  onTextDelta?: (delta: string) => void;
  onVerificationEvent?: (event: VerificationEvent) => void;
}

export interface TurnHooks {
  onToolCall?: (call: ToolCall) => void | Promise<void>;
  beforeToolExecute?: (input: {
    call: ToolCall;
    args: Record<string, unknown>;
  }) =>
    | Promise<{ skip: true; result: string } | { skip?: false } | void>
    | { skip: true; result: string }
    | { skip?: false }
    | void;
  afterToolExecute?: (input: {
    call: ToolCall;
    args: Record<string, unknown>;
    result?: string;
    error?: string;
  }) => void | Promise<void>;
}

function persistableUserContent(params: RunTurnParams): string {
  const summaries =
    params.userParts
      ?.filter((part) => part.type === "image")
      .map((part) =>
        part.type === "image" ? formatImageAuditSummary(part) : ""
      )
      .filter(Boolean) ?? [];
  return [params.userPrompt, ...summaries].filter((part) => part.trim()).join("\n");
}

export class AgentRuntime {
  private readonly tools = new Map<string, RegisteredTool>();
  private readonly maxIterations: number;
  /** Skills activated by skill_load during the current turn, keyed by session. */
  private readonly activeSkills = new Map<string, ActiveSkillConstraint[]>();
  private readonly fallbackTrackers = new Map<string, FallbackTracker>();

  constructor(private readonly cfg: RuntimeConfig) {
    this.maxIterations = cfg.maxToolIterations ?? 8;
  }

  setProvider(provider: LlmProvider): void {
    this.cfg.provider = provider;
  }

  setModel(model: string): void {
    this.cfg.model = model;
  }

  getProvider(): LlmProvider {
    return this.cfg.provider;
  }

  getModel(): string {
    return this.cfg.model;
  }

  registerTool(tool: RegisteredTool): void {
    this.tools.set(tool.name, tool);
  }

  unregisterTool(name: string): void {
    this.tools.delete(name);
  }

  listRegisteredTools(): RegisteredTool[] {
    return [...this.tools.values()];
  }

  getRegisteredTool(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  activateSkill(sessionId: string, skill: ActiveSkillConstraint): void {
    const current = this.activeSkills.get(sessionId) ?? [];
    if (!current.some((entry) => entry.name === skill.name)) {
      current.push({
        name: skill.name,
        allowedTools: [...skill.allowedTools],
      });
    }
    this.activeSkills.set(sessionId, current);
  }

  listActiveSkills(sessionId: string): ActiveSkillConstraint[] {
    return [...(this.activeSkills.get(sessionId) ?? [])];
  }

  private async buildSystemPrompt(params?: RunTurnParams): Promise<string> {
    const sections: string[] = [
      "You are Vanta Prime, an autonomous agent built by SMF Works.",
      "Respect all policy denials. If a tool is blocked, do not attempt workarounds.",
    ];
    if (params?.botId) sections.push(params.agentContext.profile.systemPrompt);

    try {
      if (params?.botId)
        assertAgentWorkspacePath(params.agentContext.profile, "IDENTITY.md", {
          peerWorkspaceRoots: params.agentContext.peerWorkspaceRoots,
        });
      const identity = await fs.readFile(
        path.join(this.cfg.workspaceRoot, "IDENTITY.md"),
        "utf8"
      );
      if (identity.trim()) sections.push(`## Identity\n${identity.trim()}`);
    } catch {
      // optional file
    }

    const memoryText = this.cfg.memory?.readMemory
      ? await this.cfg.memory.readMemory()
      : "";
    if (memoryText.trim()) {
      sections.push(wrapQuotedMemory(memoryText.trim()));
    }

    const summaries = (this.cfg.skills?.listSummaries() ?? []).filter((skill) => {
      if (!params?.agentContext.isolate || params.agentContext.unrestrictedSkills) {
        return true;
      }
      return params.agentContext.allowedSkills.includes(skill.name);
    });
    if (summaries.length > 0) {
      const list = summaries
        .map((s) => `- **${s.name}**: ${s.description}`)
        .join("\n");
      sections.push(`## Available Skills\n${list}`);
    }

    return sections.join("\n\n");
  }

  private cancelledResult(
    blockedTools: BlockedTool[] = [],
    extras: Pick<RunTurnResult, "usage" | "durationMs"> = {}
  ): RunTurnResult {
    return {
      output: CANCELLED_TURN_OUTPUT,
      cancelled: true,
      stopReason: "cancelled",
      blockedTools,
      ...extras,
    };
  }

  private addUsage(
    total: TokenUsage,
    usage: LlmCompletionResponse["usage"]
  ): void {
    if (!usage) return;
    total.promptTokens += usage.promptTokens;
    total.completionTokens += usage.completionTokens;
    total.totalTokens +=
      usage.totalTokens ?? usage.promptTokens + usage.completionTokens;
  }

  private usageIfPresent(
    total: TokenUsage,
    seen: boolean,
    estimated = false
  ): (TokenUsage & { estimated?: boolean }) | undefined {
    return seen ? { ...total, ...(estimated ? { estimated: true } : {}) } : undefined;
  }

  private turnExtras(
    startedAt: number,
    usage: TokenUsage,
    seenUsage: boolean,
    estimated = false
  ): Pick<RunTurnResult, "usage" | "durationMs"> {
    return {
      usage: this.usageIfPresent(usage, seenUsage, estimated),
      durationMs: Date.now() - startedAt,
    };
  }

  private async persistTurn(
    params: RunTurnParams,
    agentId: string,
    role: "user" | "assistant" | "tool",
    content: string,
    cancelled = false
  ): Promise<void> {
    const redacted = await this.cfg.policy.redactOutput(
      {
        agentId,
        sessionId: params.sessionId,
        toolName: "runtime.persistTurn",
        args: {},
        backend: this.cfg.backend ?? "local",
        regulatoryMode: params.settings.regulatory.enabled,
      },
      content
    );
    await this.cfg.memory?.appendTurn?.({
      sessionId: params.sessionId,
      agentId,
      role,
      ...(params.chatRun ? {
        runId: params.chatRun.runId,
        routine: params.chatRun.routine,
        ...(role === "assistant" ? { cancelled, trace: params.chatRun.trace } : {}),
      } : {}),
      content: redacted.output,
      timestamp: new Date().toISOString(),
    });
  }

  private async loadPriorHistory(
    params: RunTurnParams
  ): Promise<ChatMessage[]> {
    const budget = {
      ...DEFAULT_HISTORY_BUDGET,
      ...this.cfg.historyBudget,
    };
    let history: Array<{ role: "user" | "assistant"; content: string }> = [];
    try {
      if (this.cfg.memory?.loadHistory) {
        history = await this.cfg.memory.loadHistory(
          params.sessionId,
          budget,
          params.userPrompt
        );
      } else if (this.cfg.memory?.readSessionTurns) {
        const turns = await this.cfg.memory.readSessionTurns(params.sessionId, {
          limit: budget.maxTurns,
          maxChars: budget.maxChars,
        });
        history = selectHistoryTurns(turns, budget, params.userPrompt);
      } else if (this.cfg.memory?.readTranscript) {
        const turns = await this.cfg.memory.readTranscript(params.sessionId);
        history = selectHistoryTurns(turns, budget, params.userPrompt);
      }
    } catch {
      history = [];
    }
    return history.map((turn) => ({ role: turn.role, content: turn.content }));
  }

  private deadlineExceeded(params: RunTurnParams): boolean {
    return (
      typeof params.deadlineAt === "number" &&
      Number.isFinite(params.deadlineAt) &&
      Date.now() >= params.deadlineAt
    );
  }

  private shouldCatchProviderErrors(params: RunTurnParams): boolean {
    return Boolean(params.turnHooks || params.deadlineAt);
  }

  private estimateUsage(text: string): TokenUsage {
    const tokens = Math.max(1, Math.ceil((text || "").length / 4));
    return {
      promptTokens: tokens,
      completionTokens: tokens,
      totalTokens: tokens * 2,
    };
  }

  private deadlineResult(
    blockedTools: BlockedTool[] = [],
    extras: Pick<RunTurnResult, "usage" | "durationMs"> = {}
  ): RunTurnResult {
    return {
      output: "The turn stopped because the wall-clock deadline was reached.",
      stopReason: "deadline",
      blockedTools,
      ...extras,
    };
  }

  private providerErrorResult(
    err: unknown,
    blockedTools: BlockedTool[] = [],
    extras: Pick<RunTurnResult, "usage" | "durationMs"> = {}
  ): RunTurnResult {
    const message = err instanceof Error ? err.message : "Provider request failed";
    return {
      output: message,
      stopReason: "provider_error",
      blockedTools,
      ...extras,
    };
  }

  private resolveTool(
    name: string,
    extraTools?: RegisteredTool[],
    omitTools?: string[]
  ): RegisteredTool | undefined {
    if (omitTools?.includes(name)) return undefined;
    const extra = extraTools?.find((tool) => tool.name === name);
    if (extra) return extra;
    return this.tools.get(name);
  }

  private listTurnTools(
    extraTools?: RegisteredTool[],
    omitTools?: string[]
  ): RegisteredTool[] {
    const extras = extraTools ?? [];
    const extraNames = new Set(extras.map((tool) => tool.name));
    const omitted = new Set(omitTools ?? []);
    return [
      ...[...this.tools.values()].filter(
        (tool) => !extraNames.has(tool.name) && !omitted.has(tool.name)
      ),
      ...extras.filter((tool) => !omitted.has(tool.name)),
    ];
  }

  private async wrapApproval(
    params: RunTurnParams,
    approval: {
      toolName: string;
      args: Record<string, unknown>;
      summary: string;
      riskLevel: "medium" | "high";
      signal?: AbortSignal;
    }
  ): Promise<boolean> {
    if (!params.requestApproval) return false;
    if (params.signal?.aborted) return false;
    try {
      return await params.requestApproval(approval);
    } catch (err: unknown) {
      if (params.signal?.aborted) return false;
      throw err;
    }
  }

  private async finishCancelled(
    params: RunTurnParams,
    agentId: string,
    blockedTools: BlockedTool[] = [],
    extras: Pick<RunTurnResult, "usage" | "durationMs"> = {}
  ): Promise<RunTurnResult> {
    const result = this.cancelledResult(blockedTools, extras);
    await this.persistTurn(params, agentId, "assistant", params.chatRun?.partial() || result.output, true);
    return result;
  }

  private isTurnAborted(params: RunTurnParams): boolean {
    return Boolean(params.signal?.aborted);
  }

  private async assertIntegrity(
    params: RunTurnParams,
    phase: "turn" | "write",
    toolName?: string
  ): Promise<void> {
    if (!this.cfg.integrityGuard) return;
    await this.cfg.integrityGuard.assertReady({
      phase,
      toolName,
      sessionId: params.sessionId,
    });
  }

  async runTurn(params: RunTurnParams): Promise<RunTurnResult> {
    if (!params.agentContext?.agentId) {
      throw new Error("runTurn requires a resolved AgentContext.");
    }
    if (
      params.botId !== params.agentContext.botId ||
      (params.botId !== undefined &&
        (!params.botId ||
          params.botId !== params.agentContext.profile.id ||
          params.botId !== params.agentContext.agentId ||
          !params.agentContext.isolate))
    )
      throw new Error("Bot context mismatch");
    const agentId = params.agentContext.agentId;
    const turnSettings: VantaSecuritySettings = params.agentContext.isolate
      ? { ...params.settings, workspaceRoot: params.agentContext.workspaceRoot }
      : params.settings;
    params = { ...params, settings: turnSettings };
    const startedAt = Date.now();
    this.activeSkills.set(params.sessionId, []);

    await this.assertIntegrity(params, "turn");
    const usageTotal: TokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };
    let seenUsage = false;
    let estimatedUsage = false;

    const priorHistory = await this.loadPriorHistory(params);

    await this.persistTurn(
      params,
      agentId,
      "user",
      persistableUserContent(params)
    );

    if (params.signal?.aborted) {
      return this.finishCancelled(
        params,
        agentId,
        [],
        this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
      );
    }
    if (this.deadlineExceeded(params)) {
      const result = this.deadlineResult(
        [],
        this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
      );
      await this.persistTurn(params, agentId, "assistant", result.output);
      return result;
    }

    // Regulatory Mode: isolated registry retrieval + verification pipeline.
    if (params.settings.regulatory.enabled) {
      if (!this.cfg.registry || this.cfg.registry.listSources().length === 0) {
        const output = params.settings.regulatory.failClosedOnNoSources
          ? ABSTAIN_TEXT
          : "REGULATORY_HOLD: No validated source registry is configured.";
        await this.persistTurn(params, agentId, "assistant", output);
        return {
          output,
          regulatoryPassed: false,
          blockedTools: [],
          stopReason: "end_turn",
          ...this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage),
        };
      }

      const pipeline = new RegulatoryPipeline({
        ...this.cfg.regulatory,
        registry: this.cfg.registry,
        provider: this.accountingProvider(params, usageTotal, () => {
          seenUsage = true;
        }),
        model: this.cfg.model,
        maxTokens:
          this.cfg.regulatory?.maxTokens ?? this.cfg.maxTokens ?? 1024,
      });
      try {
        const result = await pipeline.run({
          query: params.userPrompt,
          history: priorHistory,
          signal: params.signal,
          onTextDelta: params.onTextDelta,
        });

        if (params.signal?.aborted) {
          return this.finishCancelled(
            params,
            agentId,
            [],
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
        }

        await this.persistTurn(params, agentId, "assistant", result.output);

        return {
          output: result.output,
          regulatoryPassed: result.status === "answered",
          blockedTools: [],
          manifest: result.manifest,
          stopReason: "end_turn",
          ...this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage),
        };
      } catch (err: unknown) {
        if (this.isTurnAborted(params)) {
          return this.finishCancelled(
            params,
            agentId,
            [],
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
        }
        throw err;
      }
    }

    const blockedTools: BlockedTool[] = [];
    const toolErrors: ToolError[] = [];
    const verifications: VerificationSummary[] = [];
    const systemPrompt = await this.buildSystemPrompt(params);
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...priorHistory,
      {
        role: "user",
        content: params.userPrompt,
        ...(params.userParts?.length ? { parts: params.userParts } : {}),
      },
    ];

    const toolSpecs = this.listTurnTools(params.extraTools, params.omitTools).map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    let finalOutput = "";
    let stopReason: TurnStopReason = "iteration_limit";

    for (let step = 0; step < this.maxIterations; step++) {
      if (params.signal?.aborted) {
        return this.finishCancelled(
          params,
          agentId,
          blockedTools,
          this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
        );
      }
      if (this.deadlineExceeded(params)) {
        const result = this.deadlineResult(
          blockedTools,
          this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
        );
        await this.persistTurn(params, agentId, "assistant", result.output);
        return result;
      }

      let response;
      try {
        response = await this.cfg.provider.complete({
          model: this.cfg.model,
          messages,
          tools: toolSpecs,
          temperature: 0.2,
          maxTokens: this.cfg.maxTokens,
          signal: params.signal,
          onTextDelta: params.onTextDelta,
        });
        if (response.usage) {
          seenUsage = true;
          this.addUsage(usageTotal, response.usage);
        } else if (this.shouldCatchProviderErrors(params)) {
          seenUsage = true;
          estimatedUsage = true;
          this.addUsage(usageTotal, this.estimateUsage(response.content));
        }
      } catch (err: unknown) {
        if (this.isTurnAborted(params)) {
          return this.finishCancelled(
            params,
            agentId,
            blockedTools,
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
        }
        if (this.deadlineExceeded(params)) {
          const result = this.deadlineResult(
            blockedTools,
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
          await this.persistTurn(params, agentId, "assistant", result.output);
          return result;
        }
        if (this.shouldCatchProviderErrors(params)) {
          const result = this.providerErrorResult(
            err,
            blockedTools,
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
          await this.persistTurn(params, agentId, "assistant", params.chatRun?.partial() || result.output);
          return result;
        }
        throw err;
      }

      if (params.signal?.aborted) {
        return this.finishCancelled(
          params,
          agentId,
          blockedTools,
          this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
        );
      }

      messages.push({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls.length ? response.toolCalls : undefined,
      });

      if (response.toolCalls.length === 0) {
        finalOutput = response.content;
        stopReason = "end_turn";
        break;
      }

      for (const call of response.toolCalls) {
        if (params.signal?.aborted) {
          return this.finishCancelled(
            params,
            agentId,
            blockedTools,
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
        }
        if (this.deadlineExceeded(params)) {
          const result = this.deadlineResult(
            blockedTools,
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
          await this.persistTurn(params, agentId, "assistant", result.output);
          return result;
        }
        try {
          await this.handleToolCall(
            call,
            params,
            agentId,
            messages,
            blockedTools,
            toolErrors,
            verifications,
            usageTotal,
            () => {
              seenUsage = true;
            }
          );
        } catch (err: unknown) {
          if (this.isTurnAborted(params)) {
            return this.finishCancelled(
              params,
              agentId,
              blockedTools,
              this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
            );
          }
          throw err;
        }
        if (params.signal?.aborted) {
          return this.finishCancelled(
            params,
            agentId,
            blockedTools,
            this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage)
          );
        }
      }
    }

    if (stopReason === "iteration_limit") {
      if (!finalOutput.trim()) {
        finalOutput = ITERATION_LIMIT_TURN_OUTPUT;
      }
      this.cfg.policy.getAuditLog().append({
        sessionId: params.sessionId,
        agentId,
        toolName: "runtime.runTurn",
        hookId: "runtime",
        outcome: "block",
        code: "ITERATION_LIMIT",
        reason: finalOutput,
      });
    }

    await this.persistTurn(params, agentId, "assistant", finalOutput);

    return {
      output: finalOutput,
      blockedTools,
      toolErrors,
      verifications: verifications.length > 0 ? verifications : undefined,
      stopReason,
      ...(stopReason === "iteration_limit"
        ? { code: "ITERATION_LIMIT" as const, iterationLimitReached: true }
        : {}),
      ...this.turnExtras(startedAt, usageTotal, seenUsage, estimatedUsage),
    };
  }

  private accountingProvider(
    params: RunTurnParams,
    usageTotal: TokenUsage,
    markUsage: () => void
  ): LlmProvider {
    return {
      id: this.cfg.provider.id,
      complete: async (req) => {
        const response = await this.cfg.provider.complete({
          ...req,
          maxTokens: req.maxTokens ?? this.cfg.maxTokens,
          signal: req.signal ?? params.signal,
          onTextDelta: req.onTextDelta ?? params.onTextDelta,
        });
        if (response.usage) {
          markUsage();
          this.addUsage(usageTotal, response.usage);
        }
        return response;
      },
    };
  }

  private enforceAgentIsolation(
    params: RunTurnParams,
    agentId: string,
    toolName: string,
    capability: string | undefined,
    args: Record<string, unknown>
  ): { code: string; reason: string } | null {
    const context = params.agentContext;
    if (!context.isolate && !context.peerWorkspaceRoots.length) return null;
    if (
      context.isolate &&
      toolName === "shell_exec" &&
      this.cfg.confinedShellBackend !== true
    ) {
      return {
        code: AGENT_SHELL_SANDBOX_REQUIRED,
        reason:
          "AGENT_SHELL_SANDBOX_REQUIRED: isolated agents cannot run shell_exec without a workspace-confined sandbox backend.",
      };
    }
    if (context.isolate && toolName === "persistent_consult_specialists") {
      return {
        code: "AGENT_CAPABILITY_DENIED",
        reason:
          "AGENT_CAPABILITY_DENIED: isolated agents cannot consult specialists that run under an unrestricted system context.",
      };
    }
    try {
      if (toolName === "skill_load" || toolName === "skill_resource_read") {
        const skillId =
          typeof args.name === "string"
            ? args.name
            : typeof args.skill === "string"
              ? args.skill
              : "";
        if (skillId && !context.unrestrictedSkills) {
          assertAgentSkill(context.profile, skillId, {
            audit: this.cfg.policy.getAuditLog(),
            sessionId: params.sessionId,
          });
        }
      }
      for (const key of ["path", "cwd", "file", "targetPath"] as const) {
        const raw = args[key];
        if (typeof raw !== "string" || raw.length === 0) continue;
        assertAgentWorkspacePath(context.profile, raw, {
          audit: this.cfg.policy.getAuditLog(),
          sessionId: params.sessionId,
          peerWorkspaceRoots: context.peerWorkspaceRoots,
        });
      }
    } catch (err: unknown) {
      if (isAgentError(err)) {
        return { code: err.code, reason: err.message };
      }
      return {
        code: "AGENT_WORKSPACE_VIOLATION",
        reason: err instanceof Error ? err.message : "Agent isolation check failed.",
      };
    }
    void agentId;
    void capability;
    return null;
  }

  private rewriteAgentToolPaths(
    params: RunTurnParams,
    args: Record<string, unknown>
  ): Record<string, unknown> {
    const context = params.agentContext;
    if (!context.isolate) return args;
    const out = { ...args };
    for (const key of ["path", "cwd", "file", "targetPath"] as const) {
      const raw = out[key];
      if (typeof raw !== "string" || raw.length === 0) continue;
      const resolved = path.isAbsolute(raw)
        ? raw
        : path.join(context.workspaceRoot, raw);
      out[key] = path.relative(context.backendWorkspaceRoot, resolved) || ".";
    }
    return out;
  }

  private confineIsolatedShellArgs(
    params: RunTurnParams,
    toolName: string,
    args: Record<string, unknown>
  ): Record<string, unknown> {
    const context = params.agentContext;
    if (!context.isolate || toolName !== "shell_exec") return args;
    return {
      ...args,
      cwd: path.relative(context.backendWorkspaceRoot, context.workspaceRoot) || ".",
    };
  }

  /** Checks every declared capability against the agent profile. */
  private evaluateAgentCapabilities(
    params: RunTurnParams,
    tool: RegisteredTool,
    args: Record<string, unknown>
  ): { block?: AgentBlock; ask?: CapabilityKey } {
    const context = params.agentContext;
    if (!context.isolate) return {};
    let ask: CapabilityKey | undefined;
    for (const capability of toolCapabilities(tool)) {
      const audit = this.cfg.policy.getAuditLog();
      const agentVerdict = context.relay
        ? evaluateAgentRelayedCapability(
            params.settings,
            context.profile,
            context.relay.senderOrigin,
            capability,
            args,
            { audit, sessionId: params.sessionId }
          )
        : evaluateAgentCapability(params.settings, context.profile, capability, args, {
            audit,
            sessionId: params.sessionId,
            origin: params.origin,
          });
      if (!agentVerdict.allowed) {
        return {
          block: {
            code: agentVerdict.code ?? "AGENT_CAPABILITY_DENIED",
            reason: agentVerdict.reason ?? "Agent capability denied.",
          },
        };
      }
      if (agentVerdict.mode === "ask") ask ??= capability;
    }
    return { ask };
  }

  private applyAgentCapabilities(
    params: RunTurnParams,
    agentId: string,
    tool: RegisteredTool,
    args: Record<string, unknown>,
    verdict: PolicyVerdict
  ): AgentBlock | null {
    const { block, ask } = this.evaluateAgentCapabilities(params, tool, args);
    if (block) return block;
    if (ask && verdict.action === "allow") {
      verdict.action = "require_approval";
      verdict.approval = {
        hookId: "agents.isolation",
        capability: ask,
        summary: `Approve ${ask} for agent '${agentId}'`,
        riskLevel: "medium",
      };
    }
    return null;
  }

  private recheckAgentAccess(
    params: RunTurnParams,
    agentId: string,
    tool: RegisteredTool,
    args: Record<string, unknown>,
    approved: boolean
  ): AgentBlock | null {
    const isolation = this.enforceAgentIsolation(
      params,
      agentId,
      tool.name,
      tool.requiredCapability,
      args
    );
    if (isolation) return isolation;
    const { block, ask } = this.evaluateAgentCapabilities(params, tool, args);
    if (block) return block;
    if (ask && !approved) {
      return {
        code: "APPROVAL_REQUIRED",
        reason: `Approve ${ask} for agent '${agentId}'`,
      };
    }
    return null;
  }

  private recordAgentBlock(
    params: RunTurnParams,
    agentId: string,
    call: ToolCall,
    toolName: string,
    args: Record<string, unknown>,
    { code, reason }: AgentBlock,
    messages: ChatMessage[],
    blockedTools: BlockedTool[]
  ): void {
    const classified = this.classifyAndAudit({
      sessionId: params.sessionId,
      agentId,
      toolName,
      targetKey: this.targetKeyFor(toolName, args),
      input: { code, reason },
    });
    blockedTools.push({
      toolName,
      code,
      reason,
      failureClass: classified.failureClass,
      fallback: classified.fallback,
    });
    messages.push({
      role: "tool",
      toolCallId: call.id,
      content: JSON.stringify({
        blocked: true,
        code,
        reason,
        failureClass: classified.failureClass,
        fallback: classified.fallback,
      }),
    });
  }

  private async handleToolCall(
    call: ToolCall,
    params: RunTurnParams,
    agentId: string,
    messages: ChatMessage[],
    blockedTools: BlockedTool[],
    toolErrors: ToolError[],
    verifications: VerificationSummary[],
    usageTotal: TokenUsage,
    markUsage: () => void
  ): Promise<void> {
    await params.turnHooks?.onToolCall?.(call);
    const tool = this.resolveTool(call.name, params.extraTools, params.omitTools);
    if (!tool) {
      const classified = this.classifyAndAudit({
        sessionId: params.sessionId,
        agentId,
        toolName: call.name,
        targetKey: call.name,
        input: { message: `Unknown tool: ${call.name}`, code: "UNKNOWN_TOOL" },
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({
          error: `Unknown tool: ${call.name}`,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        }),
      });
      return;
    }

    const policyArgs = tool.policyArgs
      ? await tool.policyArgs(call.arguments)
      : call.arguments;
    const backend = resolveExecutionBackend(tool, policyArgs, this.cfg.backend);

    const isolationBlock = this.enforceAgentIsolation(
      params,
      agentId,
      tool.name,
      tool.requiredCapability,
      policyArgs
    );
    if (isolationBlock) {
      const classified = this.classifyAndAudit({
        sessionId: params.sessionId,
        agentId,
        toolName: tool.name,
        targetKey: this.targetKeyFor(tool.name, call.arguments),
        input: { code: isolationBlock.code, reason: isolationBlock.reason },
      });
      blockedTools.push({
        toolName: tool.name,
        code: isolationBlock.code,
        reason: isolationBlock.reason,
        failureClass: classified.failureClass,
        fallback: classified.fallback,
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({
          blocked: true,
          code: isolationBlock.code,
          reason: isolationBlock.reason,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        }),
      });
      return;
    }

    const ctx = {
      agentId,
      sessionId: params.sessionId,
      toolName: tool.name,
      requiredCapability: tool.requiredCapability,
      requiredCapabilities: tool.requiredCapabilities,
      args: policyArgs,
      backend,
      regulatoryMode: params.settings.regulatory.enabled,
      origin: params.agentContext.relay?.senderOrigin
        ? params.agentContext.relay.senderOrigin
        : isChannelOrigin(params.origin)
          ? params.origin
          : isChannelOrigin(agentId)
            ? agentId
            : params.origin,
    };

    const verdict = await this.cfg.policy.evaluate(ctx);
    if (verdict.action !== "block") {
      const agentBlock = this.applyAgentCapabilities(params, agentId, tool, policyArgs, verdict);
      if (agentBlock) {
        this.recordAgentBlock(
          params,
          agentId,
          call,
          tool.name,
          call.arguments,
          agentBlock,
          messages,
          blockedTools
        );
        return;
      }
    }
    const effectiveVerdict =
      tool.askOnly && verdict.action === "allow"
        ? {
            ...verdict,
            action: "require_approval" as const,
            approval: {
              hookId: "plugin.ask-only",
              capability: tool.requiredCapability ?? tool.requiredCapabilities?.[0],
              summary: `Approve plugin tool '${tool.name}' (tools without verify checks are ask-only)`,
              riskLevel: "high" as const,
            },
          }
        : verdict;

    if (effectiveVerdict.action === "block") {
      const code = effectiveVerdict.blockedBy?.code ?? "POLICY_BLOCKED";
      const reason = effectiveVerdict.blockedBy?.reason ?? "Blocked by policy";
      const classified = this.classifyAndAudit({
        sessionId: params.sessionId,
        agentId,
        toolName: tool.name,
        targetKey: this.targetKeyFor(tool.name, call.arguments),
        input: { code, reason },
      });
      blockedTools.push({
        toolName: tool.name,
        code,
        reason,
        failureClass: classified.failureClass,
        fallback: classified.fallback,
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({
          blocked: true,
          code,
          reason,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        }),
      });
      return;
    }

    const skillGate = evaluateSkillAllowedTools(
      tool.name,
      this.activeSkills.get(params.sessionId) ?? []
    );
    if (!skillGate.allowed) {
      const reason =
        skillGate.reason ??
        `Tool '${tool.name}' is not permitted by the active skill allowed-tools list.`;
      this.cfg.policy.getAuditLog().append({
        sessionId: params.sessionId,
        agentId,
        toolName: tool.name,
        hookId: "runtime",
        outcome: "block",
        code: SKILL_TOOL_NOT_ALLOWED,
        reason,
      });
      const classified = this.classifyAndAudit({
        sessionId: params.sessionId,
        agentId,
        toolName: tool.name,
        targetKey: this.targetKeyFor(tool.name, call.arguments),
        input: { code: SKILL_TOOL_NOT_ALLOWED, reason },
      });
      blockedTools.push({
        toolName: tool.name,
        code: SKILL_TOOL_NOT_ALLOWED,
        reason,
        failureClass: classified.failureClass,
        fallback: classified.fallback,
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({
          blocked: true,
          code: SKILL_TOOL_NOT_ALLOWED,
          reason,
          allowedTools: skillGate.allowedTools,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        }),
      });
      return;
    }

    if (effectiveVerdict.action === "require_approval") {
      const approval = effectiveVerdict.approval;
      let approved = false;
      if (params.requestApproval && approval) {
        approved = await this.wrapApproval(params, {
          toolName: tool.name,
          args: effectiveVerdict.args,
          summary: approval.summary,
          riskLevel: approval.riskLevel,
          signal: params.signal,
        });
      }
      if (params.signal?.aborted) {
        const err = new Error("This operation was aborted");
        err.name = "AbortError";
        throw err;
      }
      params.chatRun?.approval(tool.name, approved);
      if (!approved) {
        const reason = approval?.summary ?? "Operator approval required";
        const classified = this.classifyAndAudit({
          sessionId: params.sessionId,
          agentId,
          toolName: tool.name,
          targetKey: this.targetKeyFor(tool.name, call.arguments),
          input: { code: "APPROVAL_DENIED", reason },
        });
        blockedTools.push({
          toolName: tool.name,
          code: "APPROVAL_REQUIRED",
          reason,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        });
        messages.push({
          role: "tool",
          toolCallId: call.id,
          content: JSON.stringify({
            pendingApproval: true,
            code: "APPROVAL_REQUIRED",
            summary: approval?.summary,
            failureClass: classified.failureClass,
            fallback: classified.fallback,
          }),
        });
        return;
      }
    }

    const executeArgs = await this.verifyAndRepair({
      call,
      tool,
      params,
      agentId,
      initialArgs: effectiveVerdict.args,
      policyCtx: ctx,
      messages,
      blockedTools,
      verifications,
      usageTotal,
      markUsage,
      approvalSatisfied: true,
      approved: effectiveVerdict.action === "require_approval",
    });
    if (!executeArgs) return;

    if (isWriteClassTool(tool.name)) {
      try {
        await this.assertIntegrity(params, "write", tool.name);
      } catch (err: unknown) {
        const reason =
          err instanceof Error ? err.message : "INTEGRITY_LOCKDOWN";
        const classified = this.classifyAndAudit({
          sessionId: params.sessionId,
          agentId,
          toolName: tool.name,
          targetKey: this.targetKeyFor(tool.name, executeArgs.args),
          input: { code: "INTEGRITY_LOCKDOWN", reason },
        });
        blockedTools.push({
          toolName: tool.name,
          code: "INTEGRITY_LOCKDOWN",
          reason,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        });
        messages.push({
          role: "tool",
          toolCallId: call.id,
          content: JSON.stringify({
            blocked: true,
            code: "INTEGRITY_LOCKDOWN",
            reason,
            failureClass: classified.failureClass,
            fallback: classified.fallback,
          }),
        });
        return;
      }
    }

    const hookDecision = await params.turnHooks?.beforeToolExecute?.({
      call,
      args: executeArgs.args,
    });
    if (hookDecision && hookDecision.skip) {
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: hookDecision.result,
      });
      await params.turnHooks?.afterToolExecute?.({
        call,
        args: executeArgs.args,
        result: hookDecision.result,
      });
      return;
    }

    // Hooks, approval waits, and repairs may have changed the arguments or
    // the filesystem since the first check, so check the final arguments.
    const finalArgs = copyArgs(executeArgs.args);
    const blockFinal = async (block: AgentBlock): Promise<void> => {
      this.recordAgentBlock(
        params,
        agentId,
        call,
        tool.name,
        finalArgs,
        block,
        messages,
        blockedTools
      );
      await params.turnHooks?.afterToolExecute?.({
        call,
        args: executeArgs.args,
        error: block.reason,
      });
    };
    const finalBlock = this.recheckAgentAccess(
      params,
      agentId,
      tool,
      finalArgs,
      executeArgs.approved
    );
    if (finalBlock) {
      await blockFinal(finalBlock);
      return;
    }

    const executeCtx: ToolExecutionContext = {
      sessionId: params.sessionId,
      agentId,
      agentContext: params.agentContext,
      approvalSource: params.approvalSource,
      signal: params.signal,
      deadlineAt: params.deadlineAt,
      proposalId: executeArgs.proposal?.id,
      argsSha256: executeArgs.proposal?.argsSha256,
      verificationTicket: executeArgs.ticket,
    };
    const rewrittenArgs = this.confineIsolatedShellArgs(
      params,
      tool.name,
      this.rewriteAgentToolPaths(params, finalArgs)
    );
    let executed = false;
    try {
      const rawResult = await tool.execute(copyArgs(rewrittenArgs), { ...executeCtx });
      executed = true;      const redacted = await this.cfg.policy.redactOutput(ctx, rawResult);
      if (executeArgs.proposal && this.cfg.verifier) {
        await this.runPostCheck({
          proposal: executeArgs.proposal,
          tool,
          result: rawResult,
          params,
          agentId,
          verifications,
        });
      }
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: redacted.output,
      });
      await params.turnHooks?.afterToolExecute?.({
        call,
        args: executeArgs.args,
        result: redacted.output,
      });
    } catch (err: unknown) {
      if (params.signal?.aborted) {
        throw err;
      }
      const rawMessage =
        err instanceof Error ? err.message : "Tool execution failed";
      const redacted = await this.cfg.policy.redactOutput(ctx, rawMessage);
      const errorMessage = redacted.output;
      const classified = this.classifyAndAudit({
        sessionId: params.sessionId,
        agentId,
        toolName: tool.name,
        targetKey: this.targetKeyFor(tool.name, executeArgs.args),
        input: {
          name: err instanceof Error ? err.name : undefined,
          message: errorMessage,
          error: err,
        },
      });
      const retryable = !executed && isIdempotentTool(tool);
      if (classified.failureClass === "timeout" && !retryable) {
        classified.fallback = {
          ...classified.fallback,
          retryable: false,
          maxFallbacks: 0,
          action: "stop_and_surface",
          stopCondition:
            "Stop after this timeout. The tool may already have taken effect and is not retried automatically.",
        };
      }
      if (
        retryable &&
        classified.failureClass === "timeout" &&
        !this.deadlineExceeded(params) &&
        this.trackerFor(params.sessionId).consume({
          toolName: tool.name,
          targetKey: this.targetKeyFor(tool.name, executeArgs.args),
          failureClass: "timeout",
        }).allowed
      ) {
        const retryBlock = this.recheckAgentAccess(
          params,
          agentId,
          tool,
          finalArgs,
          executeArgs.approved
        );
        if (retryBlock) {
          await blockFinal(retryBlock);
          return;
        }
        try {
          const retryCtx: ToolExecutionContext = {
            ...executeCtx,
            deadlineAt:
              typeof params.deadlineAt === "number"
                ? Math.min(params.deadlineAt, Date.now() + 5_000)
                : Date.now() + 5_000,
          };
          const retryResult = await tool.execute(copyArgs(rewrittenArgs), retryCtx);          const retryRedacted = await this.cfg.policy.redactOutput(ctx, retryResult);
          if (executeArgs.proposal && this.cfg.verifier) {
            await this.runPostCheck({
              proposal: executeArgs.proposal,
              tool,
              result: retryResult,
              params,
              agentId,
              verifications,
            });
          }
          messages.push({
            role: "tool",
            toolCallId: call.id,
            content: retryRedacted.output,
          });
          await params.turnHooks?.afterToolExecute?.({
            call,
            args: executeArgs.args,
            result: retryRedacted.output,
          });
          return;
        } catch (retryErr: unknown) {
          if (params.signal?.aborted) {
            throw retryErr;
          }
        }
      }
      toolErrors.push({
        toolName: tool.name,
        message: errorMessage,
        failureClass: classified.failureClass,
        fallback: classified.fallback,
      });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({
          error: errorMessage,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        }),
      });
      this.cfg.policy.getAuditLog().append({
        sessionId: params.sessionId,
        agentId,
        toolName: tool.name,
        hookId: "runtime",
        outcome: "block",
        code: "TOOL_EXECUTION_FAILED",
        reason: formatFailureTelemetry(errorMessage, classified.failureClass),
      });
      await params.turnHooks?.afterToolExecute?.({
        call,
        args: executeArgs.args,
        error: errorMessage,
      });
    }
  }

  private emitVerification(
    params: RunTurnParams,
    event: VerificationEvent,
    verifications: VerificationSummary[]
  ): void {
    verifications.push({
      proposalId: event.proposalId,
      parentProposalId: event.parentProposalId,
      toolName: event.toolName,
      status: event.status,
      reasons: event.reasons,
      evidenceSha256: event.evidenceSha256,
      failureClass: event.failureClass,
      fallback: event.fallback,
    });
    params.onVerificationEvent?.(event);
    this.cfg.onVerificationEvent?.(event);
  }

  private trackerFor(sessionId: string): FallbackTracker {
    const existing = this.fallbackTrackers.get(sessionId);
    if (existing) return existing;
    const created = new FallbackTracker(sessionId);
    this.fallbackTrackers.set(sessionId, created);
    return created;
  }

  private targetKeyFor(toolName: string, args: Record<string, unknown>): string {
    if (typeof args.path === "string" && args.path.length > 0) return args.path;
    if (typeof args.name === "string" && args.name.length > 0) return args.name;
    if (typeof args.command === "string" && args.command.length > 0) {
      return args.command.slice(0, 120);
    }
    return toolName;
  }

  private classifyAndAudit(input: {
    sessionId: string;
    agentId: string;
    toolName: string;
    targetKey: string;
    input: Parameters<typeof classifyFailure>[0];
  }): { failureClass: FailureClass; fallback: FallbackDirective } {
    const failureClass = classifyFailure(input.input);
    const fallback = fallbackDirective(failureClass);
    this.trackerFor(input.sessionId).peek({
      toolName: input.toolName,
      targetKey: input.targetKey,
      failureClass,
    });
    this.cfg.policy.getAuditLog().append({
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: input.toolName,
      hookId: "verify",
      outcome: isNonWideningFailure(failureClass) ? "block" : "allow",
      code: "FAILURE_CLASSIFIED",
      reason: formatFailureTelemetry(
        typeof input.input === "object" &&
          input.input &&
          "reason" in input.input &&
          typeof input.input.reason === "string"
          ? input.input.reason
          : failureClass,
        failureClass
      ),
    });
    return { failureClass, fallback };
  }

  private verificationContext(
    params: RunTurnParams,
    agentId: string,
    tool: RegisteredTool,
    approvalSatisfied: boolean,
    backend: ExecutionBackendName
  ): ToolVerificationContext {
    return {
      sessionId: params.sessionId,
      agentId,
      origin: agentId,
      workspaceRoot: this.cfg.workspaceRoot,
      regulatoryMode: params.settings.regulatory.enabled,
      backend,
      requiredCapability: tool.requiredCapability,
      requiredCapabilities: tool.requiredCapabilities,
      signal: params.signal,
      approvalSatisfied,
      networkAllowlist: params.settings.network.allowlist,
    };
  }

  private async verifyAndRepair(input: {
    call: ToolCall;
    tool: RegisteredTool;
    params: RunTurnParams;
    agentId: string;
    initialArgs: Record<string, unknown>;
    policyCtx: {
      agentId: string;
      sessionId: string;
      toolName: string;
      requiredCapability?: RegisteredTool["requiredCapability"];
      requiredCapabilities?: RegisteredTool["requiredCapabilities"];
      args: Record<string, unknown>;
      backend: ExecutionBackendName;
      regulatoryMode: boolean;
    };
    messages: ChatMessage[];
    blockedTools: BlockedTool[];
    verifications: VerificationSummary[];
    usageTotal: TokenUsage;
    markUsage: () => void;
    approvalSatisfied: boolean;
    approved: boolean;
  }): Promise<{
    args: Record<string, unknown>;
    approved: boolean;
    proposal?: Proposal;
    ticket?: {
      status: "VERIFY_PASS";
      argsSha256: string;
      proposalId: string;
      evidenceSha256?: string;
    };
  } | null> {
    const verifier = this.cfg.verifier;
    if (!verifier) {
      return { args: input.initialArgs, approved: input.approved };
    }

    const maxRepairs = this.cfg.maxVerificationRepairs ?? 2;
    let args = { ...input.initialArgs };
    let parentProposalId: string | undefined;
    let repairsUsed = 0;
    let approvalSatisfied = input.approvalSatisfied;
    let approvalGranted = input.approved;
    const blockRepair = (
      blockedArgs: Record<string, unknown>,
      block: AgentBlock
    ): null => {
      this.recordAgentBlock(
        input.params,
        input.agentId,
        input.call,
        input.tool.name,
        blockedArgs,
        block,
        input.messages,
        input.blockedTools
      );
      return null;
    };
    const checkRepairIsolation = (candidate: Record<string, unknown>) =>
      this.enforceAgentIsolation(
        input.params,
        input.agentId,
        input.tool.name,
        input.tool.requiredCapability,
        candidate
      );

    while (true) {
      if (input.params.signal?.aborted) {
        const err = new Error("This operation was aborted");
        err.name = "AbortError";
        throw err;
      }

      const proposal = createProposal({
        sessionId: input.params.sessionId,
        origin: input.agentId,
        toolName: input.tool.name,
        args,
        parentProposalId,
      });
      const proposalEvidence = verifier.persistProposal(proposal);
      this.cfg.policy.getAuditLog().append({
        sessionId: input.params.sessionId,
        agentId: input.agentId,
        toolName: input.tool.name,
        hookId: "verify",
        outcome: "allow",
        code: "PROPOSAL_CREATED",
        reason: `Proposal ${proposal.id} created`,
        evidenceSha256: proposalEvidence,
      });

      const verdict: VerificationVerdict = await verifier.verify(
        proposal,
        input.tool,
        this.verificationContext(
          input.params,
          input.agentId,
          input.tool,
          approvalSatisfied,
          input.policyCtx.backend
        )
      );

      if (verdict.status === "pass") {
        this.cfg.policy.getAuditLog().append({
          sessionId: input.params.sessionId,
          agentId: input.agentId,
          toolName: input.tool.name,
          hookId: "verify",
          outcome: "allow",
          code: "VERIFY_PASS",
          reason: `Proposal ${proposal.id} passed verification`,
          evidenceSha256: verdict.evidenceSha256,
        });
        this.emitVerification(
          input.params,
          {
            sessionId: input.params.sessionId,
            proposalId: proposal.id,
            parentProposalId: proposal.parentProposalId,
            toolName: input.tool.name,
            status: parentProposalId ? "repaired" : "pass",
            reasons: [],
            evidenceSha256: verdict.evidenceSha256,
          },
          input.verifications
        );
        return {
          args,
          approved: approvalGranted,
          proposal,
          ticket: createSelfModifyTicket({
            argsSha256: proposal.argsSha256,
            proposalId: proposal.id,
            evidenceSha256: verdict.evidenceSha256,
          }),
        };
      }

      const failReason = verdict.reasons.join("; ") || "Verification failed";
      const classified = this.classifyAndAudit({
        sessionId: input.params.sessionId,
        agentId: input.agentId,
        toolName: input.tool.name,
        targetKey: this.targetKeyFor(input.tool.name, args),
        input: {
          status: "VERIFY_FAIL",
          reasons: verdict.reasons,
          reason: failReason,
        },
      });
      this.cfg.policy.getAuditLog().append({
        sessionId: input.params.sessionId,
        agentId: input.agentId,
        toolName: input.tool.name,
        hookId: "verify",
        outcome: "block",
        code: "VERIFY_FAIL",
        reason: formatFailureTelemetry(failReason, classified.failureClass),
        evidenceSha256: verdict.evidenceSha256,
      });
      this.emitVerification(
        input.params,
        {
          sessionId: input.params.sessionId,
          proposalId: proposal.id,
          parentProposalId: proposal.parentProposalId,
          toolName: input.tool.name,
          status: "fail",
          reasons: verdict.reasons,
          evidenceSha256: verdict.evidenceSha256,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        },
        input.verifications
      );

      if (isNonWideningFailure(classified.failureClass)) {
        input.blockedTools.push({
          toolName: input.tool.name,
          code: "VERIFY_FAIL",
          reason: failReason,
          failureClass: classified.failureClass,
          fallback: classified.fallback,
        });
        input.messages.push({
          role: "tool",
          toolCallId: input.call.id,
          content: JSON.stringify({
            blocked: true,
            code: "VERIFY_FAIL",
            reasons: verdict.reasons,
            failureClass: classified.failureClass,
            fallback: classified.fallback,
          }),
        });
        return null;
      }

      if (repairsUsed >= maxRepairs) {
        const exhaustedEvidence = verdict.evidenceSha256;
        this.cfg.policy.getAuditLog().append({
          sessionId: input.params.sessionId,
          agentId: input.agentId,
          toolName: input.tool.name,
          hookId: "verify",
          outcome: "block",
          code: "VERIFY_EXHAUSTED",
          reason: verdict.reasons.join("; ") || "Verification repairs exhausted",
          evidenceSha256: exhaustedEvidence,
        });
        this.emitVerification(
          input.params,
          {
            sessionId: input.params.sessionId,
            proposalId: proposal.id,
            parentProposalId: proposal.parentProposalId,
            toolName: input.tool.name,
            status: "exhausted",
            reasons: verdict.reasons,
            evidenceSha256: exhaustedEvidence,
          },
          input.verifications
        );
        input.blockedTools.push({
          toolName: input.tool.name,
          code: "VERIFY_EXHAUSTED",
          reason: verdict.reasons.join("; ") || "Verification repairs exhausted",
        });
        input.messages.push({
          role: "tool",
          toolCallId: input.call.id,
          content: JSON.stringify({
            blocked: true,
            code: "VERIFY_EXHAUSTED",
            reasons: verdict.reasons,
          }),
        });
        return null;
      }

      repairsUsed += 1;
      const repaired = await this.requestMinimalRepair({
        call: input.call,
        tool: input.tool,
        params: input.params,
        messages: input.messages,
        reasons: verdict.reasons,
        usageTotal: input.usageTotal,
        markUsage: input.markUsage,
      });

      parentProposalId = proposal.id;
      if (!repaired) {
        args = { ...args };
        continue;
      }

      const policyArgs = input.tool.policyArgs
        ? await input.tool.policyArgs(repaired.arguments)
        : repaired.arguments;
      const repairIsolation = checkRepairIsolation(policyArgs);
      if (repairIsolation) return blockRepair(policyArgs, repairIsolation);
      const recheck = await this.cfg.policy.evaluate({
        ...input.policyCtx,
        args: policyArgs,
        backend: resolveExecutionBackend(input.tool, policyArgs, this.cfg.backend),
      });
      approvalGranted = false;
      if (recheck.action === "block") {
        args = recheck.args;
        approvalSatisfied = true;
        continue;
      }
      const recheckBlock =
        checkRepairIsolation(recheck.args) ??
        this.applyAgentCapabilities(
          input.params,
          input.agentId,
          input.tool,
          recheck.args,
          recheck
        );
      if (recheckBlock) return blockRepair(recheck.args, recheckBlock);
      if (recheck.action === "require_approval") {
        let approved = false;
        if (input.params.requestApproval && recheck.approval) {
          approved = await this.wrapApproval(input.params, {
            toolName: input.tool.name,
            args: recheck.args,
            summary: recheck.approval.summary,
            riskLevel: recheck.approval.riskLevel,
            signal: input.params.signal,
          });
        }
        if (input.params.signal?.aborted) {
          const err = new Error("This operation was aborted");
          err.name = "AbortError";
          throw err;
        }
        if (!approved) {
          // The verifier only re-evaluates global policy, so a per-agent
          // approval denial has to stop here.
          if (recheck.approval?.hookId === "agents.isolation") {
            return blockRepair(recheck.args, {
              code: "APPROVAL_REQUIRED",
              reason: recheck.approval.summary,
            });
          }
          args = recheck.args;
          approvalSatisfied = false;
          continue;
        }
        approvalGranted = true;
      }
      args = recheck.args;
      approvalSatisfied = true;
    }
  }

  private async requestMinimalRepair(input: {
    call: ToolCall;
    tool: RegisteredTool;
    params: RunTurnParams;
    messages: ChatMessage[];
    reasons: string[];
    usageTotal: TokenUsage;
    markUsage: () => void;
  }): Promise<ToolCall | null> {
    const toolSpecs = this.listTurnTools(input.params.extraTools, input.params.omitTools).map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
    // Providers reject a user message that follows unanswered tool calls.
    // These placeholders exist only in the repair request.
    let assistantIndex = input.messages.length - 1;
    while (assistantIndex >= 0 && input.messages[assistantIndex].role !== "assistant") {
      assistantIndex--;
    }
    const batch = input.messages[assistantIndex]?.toolCalls ?? [input.call];
    const answered = new Set(
      input.messages
        .slice(assistantIndex + 1)
        .filter((message) => message.role === "tool")
        .map((message) => message.toolCallId)
    );
    const pending: ChatMessage[] = batch
      .filter((pendingCall) => !answered.has(pendingCall.id))
      .map((pendingCall) => ({
        role: "tool",
        toolCallId: pendingCall.id,
        content: JSON.stringify(
          pendingCall.id === input.call.id
            ? { blocked: true, code: "VERIFY_FAIL", reasons: input.reasons }
            : { pending: true, reason: "This tool call has not run yet." }
        ),
      }));
    const repairMessages: ChatMessage[] = [
      ...input.messages,
      ...pending,
      {
        role: "user",
        content: [
          "The independent verifier rejected the previous tool proposal.",
          "Repair only the arguments. Keep the same tool name.",
          "Deterministic reasons:",
          ...input.reasons.map((reason) => `- ${reason}`),
        ].join("\n"),
      },
    ];
    const response = await this.cfg.provider.complete({
      model: this.cfg.model,
      messages: repairMessages,
      tools: toolSpecs,
      temperature: 0,
      maxTokens: this.cfg.maxTokens,
      signal: input.params.signal,
    });
    if (response.usage) {
      input.markUsage();
      this.addUsage(input.usageTotal, response.usage);
    }
    const repaired = response.toolCalls.find((call) => call.name === input.tool.name);
    return repaired ?? null;
  }

  private async runPostCheck(input: {
    proposal: Proposal;
    tool: RegisteredTool;
    result: unknown;
    params: RunTurnParams;
    agentId: string;
    verifications: VerificationSummary[];
  }): Promise<void> {
    const verifier = this.cfg.verifier;
    if (!verifier) return;
    const post = await verifier.postCheck(
      input.proposal,
      input.tool,
      input.result,
      this.verificationContext(
        input.params,
        input.agentId,
        input.tool,
        true,
        resolveExecutionBackend(input.tool, input.proposal.args, this.cfg.backend)
      )
    );
    if (post.passed) return;

    const reason = post.reason ?? "Post-check failed";
    const classified = this.classifyAndAudit({
      sessionId: input.params.sessionId,
      agentId: input.agentId,
      toolName: input.tool.name,
      targetKey: this.targetKeyFor(input.tool.name, input.proposal.args),
      input: {
        status: "POST_CHECK_FAIL",
        postCheckFailed: true,
        reason,
      },
    });
    this.cfg.policy.getAuditLog().append({
      sessionId: input.params.sessionId,
      agentId: input.agentId,
      toolName: input.tool.name,
      hookId: "verify",
      outcome: "block",
      code: "POST_CHECK_FAIL",
      reason: formatFailureTelemetry(reason, classified.failureClass),
      evidenceSha256: post.evidenceSha256,
    });
    this.emitVerification(
      input.params,
      {
        sessionId: input.params.sessionId,
        proposalId: input.proposal.id,
        parentProposalId: input.proposal.parentProposalId,
        toolName: input.tool.name,
        status: "post_check_fail",
        reasons: [reason],
        evidenceSha256: post.evidenceSha256,
        failureClass: classified.failureClass,
        fallback: classified.fallback,
      },
      input.verifications
    );
    this.cfg.onPostCheckFailure?.({
      sessionId: input.params.sessionId,
      proposalId: input.proposal.id,
      toolName: input.tool.name,
      reason,
      evidenceSha256: post.evidenceSha256,
      failureClass: classified.failureClass,
      fallback: classified.fallback,
    });

    const snapshot = this.cfg.snapshots?.findByProposalId(input.proposal.id);
    if (snapshot) {
      await restoreSnapshot(snapshot.id, {
        workspaceRoot: this.cfg.workspaceRoot,
        auditLog: this.cfg.policy.getAuditLog(),
        sessionId: input.params.sessionId,
        agentId: input.agentId,
      });
    }
  }
}
