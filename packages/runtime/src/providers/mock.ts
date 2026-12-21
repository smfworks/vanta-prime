import type {
  LlmCompletionRequest,
  LlmCompletionResponse,
  LlmProvider,
} from "../types.js";

/**
 * Deterministic in-process provider used when settings select kind "mock".
 * It never performs network I/O and never requires an API key.
 */
export class MockProvider implements LlmProvider {
  readonly id: string;

  constructor(id = "mock") {
    this.id = id;
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const last = req.messages[req.messages.length - 1];
    const imageNote = last?.parts
      ?.filter((part) => part.type === "image")
      .map((part) =>
        part.type === "image"
          ? ` image:${part.mimeType}:${part.imageSha256.slice(0, 12)}`
          : ""
      )
      .join("");
    const content =
      last?.role === "user"
        ? `mock:${req.model}:${last.content}${imageNote ?? ""}`
        : `mock:${req.model}`;
    req.onTextDelta?.(content);
    return { content, toolCalls: [] };
  }
}
