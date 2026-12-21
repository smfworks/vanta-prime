/**
 * Minimal provider surface used by the optional model judge. Kept local so
 * the verify package does not depend on the runtime package.
 */
export interface LlmJudgeMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface LlmJudgeRequest {
  model: string;
  messages: LlmJudgeMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmJudgeResponse {
  content: string;
}

export interface LlmProvider {
  readonly id: string;
  complete(req: LlmJudgeRequest): Promise<LlmJudgeResponse>;
}
