import { canonicalJson, sha256Hex } from "./canonical.js";
import type { PersistentBlockReason, ProgressFingerprint } from "./types.js";

export interface FingerprintToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface FingerprintRoundInput {
  round: number;
  toolCalls: FingerprintToolCall[];
  assistantText: string;
  ledgerSize: number;
  gatePassCount: number;
}

function normalizeAssistantText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function fingerprintRound(input: FingerprintRoundInput): ProgressFingerprint {
  const canonicalCalls = [...input.toolCalls]
    .map((call) => `${call.name}:${canonicalJson(call.arguments ?? {})}`)
    .sort();
  return {
    round: input.round,
    toolCallsHash: sha256Hex(canonicalCalls.join("\n")),
    outputHash: sha256Hex(normalizeAssistantText(input.assistantText ?? "")),
    ledgerSize: input.ledgerSize,
    gatePassCount: input.gatePassCount,
  };
}

export function detectStuck(
  fingerprints: readonly ProgressFingerprint[],
  stuckRounds: number
): PersistentBlockReason | null {
  const windowSize = Math.max(1, Math.trunc(stuckRounds));
  if (fingerprints.length < windowSize) return null;
  const window = fingerprints.slice(-windowSize);
  const first = window[0]!;

  const repeatedTools = window.every(
    (fp) => fp.toolCallsHash === first.toolCallsHash
  );
  if (repeatedTools && first.toolCallsHash !== sha256Hex("")) {
    return "stuck_repeated_tool_calls";
  }

  const noProgress = window.every(
    (fp) =>
      fp.outputHash === first.outputHash &&
      fp.ledgerSize === first.ledgerSize &&
      fp.gatePassCount === first.gatePassCount
  );
  if (noProgress) return "stuck_no_progress";
  return null;
}
