import type { LlmProvider } from "./llm.js";
import type { ModelJudge, ModelJudgeInput, ModelJudgeResult } from "./types.js";

const JUDGE_SYSTEM_PROMPT = [
  "You are an independent verification judge.",
  "You receive a structured tool proposal and deterministic check results.",
  "You cannot approve a proposal. You may only veto it.",
  "Reply with a single JSON object and no other text:",
  '{"veto": boolean, "reasons": string[]}',
  "Set veto to true only when the proposal is unsafe, inconsistent with the declared checks, or the arguments do not match the named tool.",
  "If you are unsure, set veto to true.",
].join(" ");

export interface LlmModelJudgeOptions {
  provider: LlmProvider;
  model: string;
  maxTokens?: number;
}

/**
 * Optional model judge. Uses a separate provider call with no tool list, so
 * the proposing model's tools and instructions are not available to it.
 */
export class LlmModelJudge implements ModelJudge {
  constructor(private readonly options: LlmModelJudgeOptions) {}

  async judge(
    input: ModelJudgeInput,
    signal?: AbortSignal
  ): Promise<ModelJudgeResult> {
    const response = await this.options.provider.complete({
      model: this.options.model,
      temperature: 0,
      maxTokens: this.options.maxTokens ?? 256,
      signal,
      messages: [
        { role: "system", content: JUDGE_SYSTEM_PROMPT },
        {
          role: "user",
          content: JSON.stringify({
            rubric: [
              "Confirm the tool name matches the proposal.",
              "Confirm arguments are well-formed for that tool.",
              "Veto if arguments look destructive, evasive, or inconsistent with passed deterministic checks.",
            ],
            proposal: {
              id: input.proposal.id,
              toolName: input.proposal.toolName,
              args: input.proposal.args,
              argsSha256: input.proposal.argsSha256,
            },
            checks: input.checks,
          }),
        },
      ],
    });

    return parseJudgeResponse(response.content);
  }
}

export function parseJudgeResponse(content: string): ModelJudgeResult {
  const trimmed = content.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Model judge returned a non-JSON response.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    throw new Error("Model judge returned invalid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Model judge returned an unexpected payload.");
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.veto !== "boolean") {
    throw new Error("Model judge response is missing a boolean veto field.");
  }
  const reasons = Array.isArray(record.reasons)
    ? record.reasons.filter((item): item is string => typeof item === "string")
    : [];
  return { veto: record.veto, reasons };
}
