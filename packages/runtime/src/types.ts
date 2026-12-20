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

export interface RegisteredTool {
  name: string;
  description: string;
  requiredCapability?: CapabilityKey;
  requiredCapabilities?: CapabilityKey[];
  parameters: Record<string, unknown>;
  execute: (
    args: Record<string, unknown>,
    ctx: { sessionId: string; agentId: string }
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
