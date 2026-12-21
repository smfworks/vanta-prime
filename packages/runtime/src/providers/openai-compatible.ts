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
  /**
   * Idle timeout in milliseconds. Resets on every received chunk or SSE event.
   * Default 60s. `timeoutMs` is accepted as an alias.
   */
  idleTimeoutMs?: number;
  /** Alias for `idleTimeoutMs`, kept for existing callers. */
  timeoutMs?: number;
  /**
   * Optional hard ceiling for the whole request, including streaming.
   * Unset by default so a slow but active stream is not cut off.
   */
  maxTotalTimeoutMs?: number;
  /** Default `max_tokens` for completions from this provider. */
  maxTokens?: number;
}

interface ChatCompletionJson {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id: string;
        function: { name: string; arguments: string };
      }>;
    };
    delta?: StreamDelta;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

interface StreamDelta {
  content?: string | Array<{ type?: string; text?: string }> | null;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface PartialToolCall {
  id: string;
  name: string;
  arguments: string;
}

type TimeoutKind = "idle" | "total";

function abortError(message = "This operation was aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function headerValue(res: Response, name: string): string {
  try {
    return res.headers?.get?.(name) ?? "";
  } catch {
    return "";
  }
}

function parseToolArguments(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { _raw: raw };
  }
}

function mapUsage(
  usage: ChatCompletionJson["usage"]
): LlmCompletionResponse["usage"] {
  if (!usage) return undefined;
  const promptTokens = usage.prompt_tokens ?? 0;
  const completionTokens = usage.completion_tokens ?? 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens: usage.total_tokens ?? promptTokens + completionTokens,
  };
}

function deltaText(content: StreamDelta["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("");
}

function mapJsonCompletion(json: ChatCompletionJson): LlmCompletionResponse {
  const msg = json.choices?.[0]?.message;
  const toolCalls: ToolCall[] = (msg?.tool_calls ?? []).map((tc) => ({
    id: tc.id,
    name: tc.function.name,
    arguments: parseToolArguments(tc.function.arguments),
  }));
  return {
    content: msg?.content ?? "",
    toolCalls,
    usage: mapUsage(json.usage),
  };
}

function shouldParseAsJson(res: Response): boolean {
  const contentType = headerValue(res, "content-type").toLowerCase();
  if (contentType.includes("text/event-stream")) return false;
  if (contentType.includes("application/json")) return true;
  // Test doubles and some servers omit headers; prefer json() when no body stream exists.
  return !res.body && typeof (res as { json?: unknown }).json === "function";
}

/**
 * Works with any OpenAI-compatible chat completions endpoint: local Ollama,
 * vLLM, LM Studio, and hosted gateways.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly idleTimeoutMs: number;
  private readonly maxTotalTimeoutMs?: number;
  private readonly maxTokens?: number;

  constructor(config: OpenAiCompatibleConfig) {
    this.id = config.id ?? "openai-compatible";
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.idleTimeoutMs = config.idleTimeoutMs ?? config.timeoutMs ?? 60_000;
    this.maxTotalTimeoutMs = config.maxTotalTimeoutMs;
    this.maxTokens = config.maxTokens;
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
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
      if (m.parts?.some((part) => part.type === "image")) {
        return {
          role: m.role,
          content: m.parts.map((part) => {
            if (part.type === "text") {
              return { type: "text", text: part.text };
            }
            return {
              type: "image_url",
              image_url: { url: part.dataUri ?? "" },
            };
          }),
        };
      }
      return { role: m.role, content: m.content };
    });

    const body: Record<string, unknown> = {
      model: req.model,
      temperature: req.temperature ?? 0.2,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };

    const maxTokens = req.maxTokens ?? this.maxTokens;
    if (typeof maxTokens === "number" && Number.isFinite(maxTokens)) {
      body.max_tokens = maxTokens;
    }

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
    let timeoutKind: TimeoutKind | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;

    const bumpIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timeoutKind = "idle";
        timeoutController.abort();
      }, this.idleTimeoutMs);
    };

    bumpIdle();
    if (
      typeof this.maxTotalTimeoutMs === "number" &&
      Number.isFinite(this.maxTotalTimeoutMs) &&
      this.maxTotalTimeoutMs > 0
    ) {
      totalTimer = setTimeout(() => {
        timeoutKind = "total";
        timeoutController.abort();
      }, this.maxTotalTimeoutMs);
    }

    const combined = combineAbortSignals([
      timeoutController.signal,
      req.signal,
    ]);

    const throwIfAborted = (): void => {
      if (req.signal?.aborted) throw abortError();
      if (timeoutKind === "idle") {
        throw new Error(
          `Provider '${this.id}' idle timeout after ${this.idleTimeoutMs}ms`
        );
      }
      if (timeoutKind === "total") {
        throw new Error(
          `Provider '${this.id}' exceeded max total timeout of ${this.maxTotalTimeoutMs}ms`
        );
      }
      if (combined.signal.aborted) throw abortError();
    };

    try {
      throwIfAborted();
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: combined.signal,
        });
      } catch (err: unknown) {
        throwIfAborted();
        throw err;
      }

      bumpIdle();

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(
          `Provider '${this.id}' HTTP ${res.status}: ${errText.slice(0, 500)}`
        );
      }

      if (shouldParseAsJson(res)) {
        const json = (await res.json()) as ChatCompletionJson;
        throwIfAborted();
        return mapJsonCompletion(json);
      }

      return await this.readSseCompletion(
        res,
        req,
        combined.signal,
        bumpIdle,
        throwIfAborted
      );
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
      combined.cleanup();
    }
  }

  private async readSseCompletion(
    res: Response,
    req: LlmCompletionRequest,
    signal: AbortSignal,
    bumpIdle: () => void,
    throwIfAborted: () => void
  ): Promise<LlmCompletionResponse> {
    if (!res.body) {
      if (typeof (res as { text?: unknown }).text === "function") {
        const text = await res.text();
        return this.assembleSseText(text, req);
      }
      throw new Error(`Provider '${this.id}' returned an empty streaming body`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    const toolCalls = new Map<number, PartialToolCall>();
    let usage: LlmCompletionResponse["usage"];

    const onAbort = (): void => {
      void reader.cancel().catch(() => undefined);
    };
    if (signal.aborted) {
      onAbort();
      throwIfAborted();
    }
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      while (true) {
        throwIfAborted();
        const chunk = await this.readChunk(reader, signal, throwIfAborted);
        if (chunk.done) break;
        bumpIdle();
        buffer += decoder.decode(chunk.value, { stream: true });
        const parsed = this.consumeSseBuffer(buffer, false);
        buffer = parsed.rest;
        for (const event of parsed.events) {
          const applied = this.applySseEvent(event, toolCalls, req.onTextDelta);
          content += applied.content;
          if (applied.usage) usage = applied.usage;
        }
      }
      buffer += decoder.decode();
      const parsed = this.consumeSseBuffer(buffer, true);
      for (const event of parsed.events) {
        const applied = this.applySseEvent(event, toolCalls, req.onTextDelta);
        content += applied.content;
        if (applied.usage) usage = applied.usage;
      }
    } catch (err: unknown) {
      throwIfAborted();
      throw err;
    } finally {
      signal.removeEventListener("abort", onAbort);
      try {
        reader.releaseLock();
      } catch {
        // reader may already be cancelled
      }
    }

    throwIfAborted();
    return {
      content,
      toolCalls: this.finalizeToolCalls(toolCalls),
      usage,
    };
  }

  private assembleSseText(
    text: string,
    req: LlmCompletionRequest
  ): LlmCompletionResponse {
    let content = "";
    const toolCalls = new Map<number, PartialToolCall>();
    let usage: LlmCompletionResponse["usage"];
    const parsed = this.consumeSseBuffer(text, true);
    for (const event of parsed.events) {
      const applied = this.applySseEvent(event, toolCalls, req.onTextDelta);
      content += applied.content;
      if (applied.usage) usage = applied.usage;
    }
    return {
      content,
      toolCalls: this.finalizeToolCalls(toolCalls),
      usage,
    };
  }

  private async readChunk(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    signal: AbortSignal,
    throwIfAborted: () => void
  ): Promise<ReadableStreamReadResult<Uint8Array>> {
    if (signal.aborted) {
      throwIfAborted();
      throw abortError();
    }
    return await new Promise((resolve, reject) => {
      const onAbort = (): void => {
        try {
          throwIfAborted();
          reject(abortError());
        } catch (err: unknown) {
          reject(err);
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      reader.read().then(
        (result) => {
          signal.removeEventListener("abort", onAbort);
          resolve(result);
        },
        (err: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  }

  private consumeSseBuffer(
    buffer: string,
    flush: boolean
  ): { events: string[]; rest: string } {
    const normalized = buffer.replace(/\r\n/g, "\n");
    const parts = normalized.split("\n\n");
    if (!flush) {
      const rest = parts.pop() ?? "";
      return { events: parts, rest };
    }
    return {
      events: parts.filter((part) => part.trim().length > 0),
      rest: "",
    };
  }

  private applySseEvent(
    rawEvent: string,
    toolCalls: Map<number, PartialToolCall>,
    onTextDelta?: (delta: string) => void
  ): { content: string; usage?: LlmCompletionResponse["usage"] } {
    const dataLines: string[] = [];
    for (const line of rawEvent.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return { content: "" };
    const payload = dataLines.join("\n");
    if (payload === "[DONE]") return { content: "" };

    let json: ChatCompletionJson;
    try {
      json = JSON.parse(payload) as ChatCompletionJson;
    } catch {
      return { content: "" };
    }

    const delta = json.choices?.[0]?.delta;
    const text = deltaText(delta?.content);
    if (text) onTextDelta?.(text);

    for (const call of delta?.tool_calls ?? []) {
      const index = typeof call.index === "number" ? call.index : 0;
      const current = toolCalls.get(index) ?? { id: "", name: "", arguments: "" };
      if (call.id) current.id = call.id;
      if (call.function?.name) current.name = call.function.name;
      if (call.function?.arguments) current.arguments += call.function.arguments;
      toolCalls.set(index, current);
    }

    return { content: text, usage: mapUsage(json.usage) };
  }

  private finalizeToolCalls(toolCalls: Map<number, PartialToolCall>): ToolCall[] {
    return [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call], fallbackIndex) => ({
        id: call.id || `call_${fallbackIndex}`,
        name: call.name,
        arguments: parseToolArguments(call.arguments),
      }));
  }
}
