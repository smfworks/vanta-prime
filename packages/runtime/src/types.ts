import type { CapabilityKey } from "@vanta-prime/policy";

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ToolExecutionContext {
  sessionId: string;
  agentId: string;
  approvalSource?: string;
}

export interface RegisteredTool {
  name: string;
  description: string;
  requiredCapability?: CapabilityKey;
  requiredCapabilities?: CapabilityKey[];
  parameters: Record<string, unknown>;
  /** Enrich policy and approval metadata without changing model-visible args. */
  policyArgs?: (
    args: Record<string, unknown>
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  execute: (
    args: Record<string, unknown>,
    ctx: ToolExecutionContext
  ) => Promise<string>;
}

export interface LlmCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  temperature?: number;
  maxTokens?: number;
}

export interface LlmCompletionResponse {
  content: string;
  toolCalls: ToolCall[];
  usage?: { promptTokens: number; completionTokens: number };
}

export interface LlmProvider {
  readonly id: string;
  complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}
