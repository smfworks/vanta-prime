import crypto from "node:crypto";
import type { AuditLog } from "./audit.js";

export const SELF_MODIFY_UNVERIFIED = "SELF_MODIFY_UNVERIFIED" as const;

export interface SelfModifyTicket {
  status: "VERIFY_PASS";
  argsSha256: string;
  proposalId: string;
  evidenceSha256?: string;
}

export interface SelfModifyGateInput {
  ticket?: SelfModifyTicket | null;
  argsSha256: string;
  audit: AuditLog;
  sessionId: string;
  agentId: string;
  toolName: string;
}

export type SelfModifyGateResult =
  | { ok: true; ticket: SelfModifyTicket }
  | { ok: false; code: typeof SELF_MODIFY_UNVERIFIED; reason: string };

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      return null;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const nested = input[key];
    if (nested === undefined) continue;
    out[key] = canonicalize(nested);
  }
  return out;
}

/** SHA-256 of canonical JSON args; must match proposal `argsSha256`. */
export function hashSelfModifyArgs(args: Record<string, unknown>): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalize(args)), "utf8")
    .digest("hex");
}

export function createSelfModifyTicket(input: {
  argsSha256: string;
  proposalId: string;
  evidenceSha256?: string;
}): SelfModifyTicket {
  const ticket: SelfModifyTicket = {
    status: "VERIFY_PASS",
    argsSha256: input.argsSha256,
    proposalId: input.proposalId,
  };
  if (input.evidenceSha256) ticket.evidenceSha256 = input.evidenceSha256;
  return ticket;
}

/**
 * Self-modification writes commit only when a VERIFY_PASS ticket is bound to
 * the exact args digest. Missing or mismatched tickets write nothing.
 */
export function enforceSelfModifyGate(
  input: SelfModifyGateInput
): SelfModifyGateResult {
  const ticket = input.ticket;
  if (
    !ticket ||
    ticket.status !== "VERIFY_PASS" ||
    typeof ticket.argsSha256 !== "string" ||
    ticket.argsSha256.length === 0 ||
    typeof ticket.proposalId !== "string" ||
    ticket.proposalId.length === 0
  ) {
    const reason =
      "Self-modification requires a VERIFY_PASS ticket bound to the proposal args digest.";
    input.audit.append({
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: input.toolName,
      hookId: "self-modify-gate",
      outcome: "block",
      code: SELF_MODIFY_UNVERIFIED,
      reason,
    });
    return { ok: false, code: SELF_MODIFY_UNVERIFIED, reason };
  }

  if (ticket.argsSha256 !== input.argsSha256) {
    const reason =
      "Self-modification ticket argsSha256 does not match the write arguments.";
    input.audit.append({
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: input.toolName,
      hookId: "self-modify-gate",
      outcome: "block",
      code: SELF_MODIFY_UNVERIFIED,
      reason,
    });
    return { ok: false, code: SELF_MODIFY_UNVERIFIED, reason };
  }

  return { ok: true, ticket };
}
