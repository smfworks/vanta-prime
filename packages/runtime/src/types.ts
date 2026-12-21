import type { CapabilityKey } from "@vanta-prime/policy";
import type {
  PropertyCheckResult,
  ToolPostVerifyFn,
  ToolVerificationContext,
  ToolVerifyFn,
} from "@vanta-prime/verify";

export type ExecutionBackendName = "local" | "docker" | "ssh";

export type {
  PropertyCheckResult,
  ToolPostVerifyFn,
  ToolVerificationContext,
  ToolVerifyFn,
};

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
  /** AbortSignal for the active turn; tools should stop work when it fires. */
  signal?: AbortSignal;
  /** Absolute deadline (epoch ms) for the active turn, when one is set. */
  deadlineAt?: number;
  proposalId?: string;
  argsSha256?: string;
  verificationTicket?: {
    status: "VERIFY_PASS";
    argsSha256: string;
    proposalId: string;
    evidenceSha256?: string;
  };
}

export interface RegisteredTool {
  name: string;
  description: string;
  requiredCapability?: CapabilityKey;
  requiredCapabilities?: CapabilityKey[];
  parameters: Record<string, unknown>;
  /** Execution backend this tool runs on. Defaults to the runtime backend, then `"local"`. */
  backend?: ExecutionBackendName;
  /** Resolve the active backend from call arguments (for example `subagent_spawn`). */
  resolveBackend?: (
    args: Record<string, unknown>
  ) => ExecutionBackendName | undefined;
  /** Enrich policy and approval metadata without changing model-visible args. */
  policyArgs?: (
    args: Record<string, unknown>
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  execute: (
    args: Record<string, unknown>,
    ctx: ToolExecutionContext
  ) => Promise<string>;
  /** Deterministic pre-execution property check. */
  verify?: ToolVerifyFn;
  /** Deterministic post-execution property check. */
  postVerify?: ToolPostVerifyFn;
  /**
   * When true, an otherwise-allowed policy verdict is upgraded to ask.
   * Plugin tools without verify declarations set this.
   */
  askOnly?: boolean;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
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
  /** Optional abort signal for the in-flight completion request. */
  signal?: AbortSignal;
  /** Optional live text callback invoked as streamed content deltas arrive. */
  onTextDelta?: (delta: string) => void;
}

export interface LlmCompletionResponse {
  content: string;
  toolCalls: ToolCall[];
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens?: number;
  };
}

export interface LlmProvider {
  readonly id: string;
  complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}
