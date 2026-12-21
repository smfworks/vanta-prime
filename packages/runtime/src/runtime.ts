import fs from "node:fs/promises";
import path from "node:path";
import type { PolicyEngine, VantaSecuritySettings } from "@vanta-prime/policy";
import type { ValidatedSourceRegistry } from "@vanta-prime/sources";
import type {
  ChatMessage,
  LlmProvider,
  RegisteredTool,
  ToolCall,
} from "./types.js";
import {
  ABSTAIN_TEXT,
  RegulatoryPipeline,
  type CitationsManifest,
  type RegulatoryPipelineConfig,
} from "./regulatory/pipeline.js";

export interface SkillSummaryLike {
  name: string;
  description: string;
}

export interface SkillProvider {
  listSummaries(): SkillSummaryLike[];
}

export interface MemoryProvider {
  readMemory?(): Promise<string> | string;
  appendTurn?(record: {
    sessionId: string;
    agentId: string;
    role: "user" | "assistant" | "tool";
    content: string;
    timestamp: string;
  }): Promise<void>;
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
}

export interface BlockedTool {
  toolName: string;
  code: string;
  reason: string;
}

export type TurnStopReason = "end_turn" | "cancelled" | "max_iterations";

export interface RunTurnResult {
  output: string;
  regulatoryPassed?: boolean;
  blockedTools: BlockedTool[];
  manifest?: CitationsManifest;
  /** True when the turn stopped because its AbortSignal fired. */
  cancelled?: boolean;
  stopReason?: TurnStopReason;
}

export const CANCELLED_TURN_OUTPUT = "Turn cancelled.";

export interface RunTurnParams {
  sessionId: string;
  agentId?: string;
  userPrompt: string;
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
}

export class AgentRuntime {
  private readonly tools = new Map<string, RegisteredTool>();
  private readonly maxIterations: number;

  constructor(private readonly cfg: RuntimeConfig) {
    this.maxIterations = cfg.maxToolIterations ?? 8;
  }

  registerTool(tool: RegisteredTool): void {
    this.tools.set(tool.name, tool);
  }

  private async buildSystemPrompt(): Promise<string> {
    const sections: string[] = [
      "You are Vanta Prime, an autonomous agent built by SMF Works.",
      "Respect all policy denials. If a tool is blocked, do not attempt workarounds.",
    ];

    try {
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
      sections.push(`## Durable Memory\n${memoryText.trim()}`);
    }

    const summaries = this.cfg.skills?.listSummaries() ?? [];
    if (summaries.length > 0) {
      const list = summaries
        .map((s) => `- **${s.name}**: ${s.description}`)
        .join("\n");
      sections.push(`## Available Skills\n${list}`);
    }

    return sections.join("\n\n");
  }

  private cancelledResult(blockedTools: BlockedTool[] = []): RunTurnResult {
    return {
      output: CANCELLED_TURN_OUTPUT,
      cancelled: true,
      stopReason: "cancelled",
      blockedTools,
    };
  }

  private async finishCancelled(
    params: RunTurnParams,
    agentId: string,
    blockedTools: BlockedTool[] = []
  ): Promise<RunTurnResult> {
    const result = this.cancelledResult(blockedTools);
    await this.cfg.memory?.appendTurn?.({
      sessionId: params.sessionId,
      agentId,
      role: "assistant",
      content: result.output,
      timestamp: new Date().toISOString(),
    });
    return result;
  }

  private isTurnAborted(params: RunTurnParams): boolean {
    return Boolean(params.signal?.aborted);
  }

  async runTurn(params: RunTurnParams): Promise<RunTurnResult> {
    const agentId = params.agentId ?? "primary";
    const timestamp = () => new Date().toISOString();

    await this.cfg.memory?.appendTurn?.({
      sessionId: params.sessionId,
      agentId,
      role: "user",
      content: params.userPrompt,
      timestamp: timestamp(),
    });

    if (params.signal?.aborted) {
      return this.finishCancelled(params, agentId);
    }

    // Regulatory Mode: isolated registry retrieval + verification pipeline.
    if (params.settings.regulatory.enabled) {
      if (!this.cfg.registry || this.cfg.registry.listSources().length === 0) {
        const output = params.settings.regulatory.failClosedOnNoSources
          ? ABSTAIN_TEXT
          : "REGULATORY_HOLD: No validated source registry is configured.";
        await this.cfg.memory?.appendTurn?.({
          sessionId: params.sessionId,
          agentId,
          role: "assistant",
          content: output,
          timestamp: timestamp(),
        });
        return {
          output,
          regulatoryPassed: false,
          blockedTools: [],
          stopReason: "end_turn",
        };
      }

      const pipeline = new RegulatoryPipeline({
        registry: this.cfg.registry,
        provider: this.cfg.provider,
        model: this.cfg.model,
        ...this.cfg.regulatory,
      });
      try {
        const result = await pipeline.run({
          query: params.userPrompt,
          signal: params.signal,
        });

        if (params.signal?.aborted) {
          return this.finishCancelled(params, agentId);
        }

        await this.cfg.memory?.appendTurn?.({
          sessionId: params.sessionId,
          agentId,
          role: "assistant",
          content: result.output,
          timestamp: timestamp(),
        });

        return {
          output: result.output,
          regulatoryPassed: result.status === "answered",
          blockedTools: [],
          manifest: result.manifest,
          stopReason: "end_turn",
        };
      } catch (err: unknown) {
        if (this.isTurnAborted(params)) {
          return this.finishCancelled(params, agentId);
        }
        throw err;
      }
    }

    const blockedTools: BlockedTool[] = [];
    const systemPrompt = await this.buildSystemPrompt();
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: params.userPrompt },
    ];

    const toolSpecs = [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    let finalOutput = "";
    let stopReason: TurnStopReason = "max_iterations";

    for (let step = 0; step < this.maxIterations; step++) {
      if (params.signal?.aborted) {
        return this.finishCancelled(params, agentId, blockedTools);
      }

      let response;
      try {
        response = await this.cfg.provider.complete({
          model: this.cfg.model,
          messages,
          tools: toolSpecs,
          temperature: 0.2,
          signal: params.signal,
        });
      } catch (err: unknown) {
        if (this.isTurnAborted(params)) {
          return this.finishCancelled(params, agentId, blockedTools);
        }
        throw err;
      }

      if (params.signal?.aborted) {
        return this.finishCancelled(params, agentId, blockedTools);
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
          return this.finishCancelled(params, agentId, blockedTools);
        }
        try {
          await this.handleToolCall(call, params, agentId, messages, blockedTools);
        } catch (err: unknown) {
          if (this.isTurnAborted(params)) {
            return this.finishCancelled(params, agentId, blockedTools);
          }
          throw err;
        }
        if (params.signal?.aborted) {
          return this.finishCancelled(params, agentId, blockedTools);
        }
      }
    }

    await this.cfg.memory?.appendTurn?.({
      sessionId: params.sessionId,
      agentId,
      role: "assistant",
      content: finalOutput,
      timestamp: timestamp(),
    });

    return { output: finalOutput, blockedTools, stopReason };
  }

  private async handleToolCall(
    call: ToolCall,
    params: RunTurnParams,
    agentId: string,
    messages: ChatMessage[],
    blockedTools: BlockedTool[]
  ): Promise<void> {
    const tool = this.tools.get(call.name);
    if (!tool) {
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({ error: `Unknown tool: ${call.name}` }),
      });
      return;
    }

    const policyArgs = tool.policyArgs
      ? await tool.policyArgs(call.arguments)
      : call.arguments;
    const ctx = {
      agentId,
      sessionId: params.sessionId,
      toolName: tool.name,
      requiredCapability: tool.requiredCapability,
      requiredCapabilities: tool.requiredCapabilities,
      args: policyArgs,
      backend: "local" as const,
      regulatoryMode: params.settings.regulatory.enabled,
    };

    const verdict = await this.cfg.policy.evaluate(ctx);

    if (verdict.action === "block") {
      const code = verdict.blockedBy?.code ?? "POLICY_BLOCKED";
      const reason = verdict.blockedBy?.reason ?? "Blocked by policy";
      blockedTools.push({ toolName: tool.name, code, reason });
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({ blocked: true, code, reason }),
      });
      return;
    }

    if (verdict.action === "require_approval") {
      const approval = verdict.approval;
      let approved = false;
      if (params.requestApproval && approval) {
        approved = await params.requestApproval({
          toolName: tool.name,
          args: verdict.args,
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
      if (!approved) {
        blockedTools.push({
          toolName: tool.name,
          code: "APPROVAL_REQUIRED",
          reason: approval?.summary ?? "Operator approval required",
        });
        messages.push({
          role: "tool",
          toolCallId: call.id,
          content: JSON.stringify({
            pendingApproval: true,
            code: "APPROVAL_REQUIRED",
            summary: approval?.summary,
          }),
        });
        return;
      }
    }

    try {
      const rawResult = await tool.execute(verdict.args, {
        sessionId: params.sessionId,
        agentId,
        approvalSource: params.approvalSource,
        signal: params.signal,
      });
      const redacted = await this.cfg.policy.redactOutput(ctx, rawResult);
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: redacted.output,
      });
    } catch (err: unknown) {
      if (params.signal?.aborted) {
        throw err;
      }
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: JSON.stringify({
          error: err instanceof Error ? err.message : "Tool execution failed",
        }),
      });
    }
  }
}
