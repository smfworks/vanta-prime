import { combineAbortSignals } from "../abort.js";
import type {
  ChatMessage,
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmProvider,
  ToolCall,
} from "../types.js";

export interface OpenAiCompatibleConfig {
  id?: string;
  baseUrl: string;
  apiKey?: string;
  /** Per-request timeout in milliseconds (default 60s). */
  timeoutMs?: number;
}

/**
 * Works with any OpenAI-compatible chat completions endpoint: local Ollama,
 * vLLM, LM Studio, and hosted gateways.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(config: OpenAiCompatibleConfig) {
    this.id = config.id ?? "openai-compatible";
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 60_000;
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const messages = req.messages.map((m: ChatMessage) => {
      if (m.role === "tool") {
        return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      }
      if (m.role === "assistant" && m.toolCalls?.length) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });

    const body: Record<string, unknown> = {
      model: req.model,
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? 2048,
      messages,
    };

    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), this.timeoutMs);
    const combined = combineAbortSignals([timeoutController.signal, req.signal]);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: combined.signal,
      });
    } finally {
      clearTimeout(timer);
      combined.cleanup();
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(
        `Provider '${this.id}' HTTP ${res.status}: ${errText.slice(0, 500)}`
      );
    }

    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
      usage?: { prompt_tokens: number; completion_tokens: number };
    };

    const msg = json.choices?.[0]?.message;
    const toolCalls: ToolCall[] = (msg?.tool_calls ?? []).map((tc) => {
      let parsed: Record<string, unknown> = {};
      if (tc.function.arguments) {
        try {
          parsed = JSON.parse(tc.function.arguments) as Record<string, unknown>;
        } catch {
          parsed = { _raw: tc.function.arguments };
        }
      }
      return { id: tc.id, name: tc.function.name, arguments: parsed };
    });

    return {
      content: msg?.content ?? "",
      toolCalls,
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
          }
        : undefined,
    };
  }
}
