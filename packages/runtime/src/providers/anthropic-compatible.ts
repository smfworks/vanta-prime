import { combineAbortSignals } from "../abort.js";
import type {
  ChatMessage,
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmProvider,
} from "../types.js";

export interface AnthropicCompatibleConfig {
  id?: string;
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  maxTokens?: number;
}

interface AnthropicResponse {
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

function mapMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages
    .filter((message) => message.role !== "system")
    .map((message) => {
      if (message.parts?.some((part) => part.type === "image")) {
        return {
          role: message.role === "assistant" ? "assistant" : "user",
          content: message.parts.map((part) => {
            if (part.type === "text") {
              return { type: "text", text: part.text };
            }
            const data = part.dataUri?.split(",")[1] ?? "";
            return {
              type: "image",
              source: {
                type: "base64",
                media_type: part.mimeType,
                data,
              },
            };
          }),
        };
      }
      return {
        role: message.role === "assistant" ? "assistant" : "user",
        content: message.content,
      };
    });
}

/**
 * Minimal Anthropic-compatible messages client used by the provider registry.
 */
export class AnthropicCompatibleProvider implements LlmProvider {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly maxTokens?: number;

  constructor(config: AnthropicCompatibleConfig) {
    this.id = config.id ?? "anthropic-compatible";
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 60_000;
    this.maxTokens = config.maxTokens;
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (this.apiKey) headers["x-api-key"] = this.apiKey;

    const system = req.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n");

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? this.maxTokens ?? 1024,
      messages: mapMessages(req.messages),
    };
    if (system) body.system = system;

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    const combined = combineAbortSignals([timeout.signal, req.signal]);
    try {
      const res = await fetch(`${this.baseUrl}/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: combined.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(
          `Provider '${this.id}' HTTP ${res.status}: ${errText.slice(0, 500)}`
        );
      }
      const json = (await res.json()) as AnthropicResponse;
      const content = (json.content ?? [])
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .join("");
      req.onTextDelta?.(content);
      const promptTokens = json.usage?.input_tokens ?? 0;
      const completionTokens = json.usage?.output_tokens ?? 0;
      return {
        content,
        toolCalls: [],
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
        },
      };
    } finally {
      clearTimeout(timer);
      combined.cleanup();
    }
  }
}
