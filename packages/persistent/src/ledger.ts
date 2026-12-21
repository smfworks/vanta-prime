import { sha256Canonical } from "./canonical.js";
import {
  SIDE_EFFECT_SUMMARY_MAX,
  type SideEffectEntry,
  type SideEffectLedger,
  type SideEffectStatus,
} from "./types.js";

export const SIDE_EFFECT_TOOL_NAMES = new Set([
  "fs_write",
  "file_write",
  "fs_delete",
  "skill_write",
  "skill_create",
  "skill_refine",
  "memory_write",
  "shell_exec",
  "snapshot_restore",
  "cron_create",
  "cron_delete",
  "cron_setEnabled",
  "subagent_spawn",
]);

export function isSideEffectTool(
  toolName: string,
  requiredCapabilities?: readonly string[]
): boolean {
  if (SIDE_EFFECT_TOOL_NAMES.has(toolName)) return true;
  if (!requiredCapabilities) return false;
  return requiredCapabilities.some((cap) =>
    /write|delete|exec|spawn|modify|cron/i.test(cap)
  );
}

/** Canonical key aligned with Proposal.argsSha256. */
export function sideEffectKey(
  toolName: string,
  args: Record<string, unknown>
): string {
  return `${toolName}:${sha256Canonical(args)}`;
}

export function summarizeArgs(
  args: Record<string, unknown>,
  redact: (text: string) => string = (text) => text
): string {
  const raw = JSON.stringify(args);
  const redacted = redact(raw);
  if (redacted.length <= SIDE_EFFECT_SUMMARY_MAX) return redacted;
  return `${redacted.slice(0, SIDE_EFFECT_SUMMARY_MAX - 1)}…`;
}

export interface DuplicateCheck {
  suppress: boolean;
  block: boolean;
  entry?: SideEffectEntry;
}

export function checkDuplicate(
  ledger: SideEffectLedger,
  key: string
): DuplicateCheck {
  const entry = [...ledger.entries].reverse().find((item) => item.key === key);
  if (!entry) return { suppress: false, block: false };
  if (entry.status === "failed") return { suppress: false, block: false, entry };
  if (entry.status === "succeeded" || entry.status === "unknown") {
    const prior = ledger.suppressionCounts[key] ?? 0;
    return {
      suppress: true,
      block: prior + 1 >= 2,
      entry,
    };
  }
  return { suppress: false, block: false, entry };
}

export function recordSideEffect(
  ledger: SideEffectLedger,
  input: {
    key: string;
    toolName: string;
    argsSummary: string;
    round: number;
    at: string;
    status: SideEffectStatus;
  }
): SideEffectLedger {
  const existingIndex = ledger.entries.findIndex((item) => item.key === input.key);
  const entries = [...ledger.entries];
  if (existingIndex >= 0) {
    const current = entries[existingIndex]!;
    entries[existingIndex] = {
      ...current,
      argsSummary: input.argsSummary,
      round: input.round,
      at: input.at,
      status: input.status,
      repeatCount: current.repeatCount + 1,
    };
  } else {
    entries.push({
      key: input.key,
      toolName: input.toolName,
      argsSummary: input.argsSummary,
      round: input.round,
      at: input.at,
      status: input.status,
      repeatCount: 1,
    });
  }
  return { ...ledger, entries };
}

export function recordSuppression(
  ledger: SideEffectLedger,
  key: string
): SideEffectLedger {
  return {
    ...ledger,
    suppressionCounts: {
      ...ledger.suppressionCounts,
      [key]: (ledger.suppressionCounts[key] ?? 0) + 1,
    },
  };
}
