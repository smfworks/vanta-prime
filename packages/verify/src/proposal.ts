import crypto from "node:crypto";
import { sha256Canonical } from "./canonical.js";
import type { Proposal } from "./types.js";

export interface CreateProposalInput {
  sessionId: string;
  origin: string;
  toolName: string;
  args: Record<string, unknown>;
  parentProposalId?: string;
  id?: string;
  createdAt?: string;
}

export function hashProposalArgs(args: Record<string, unknown>): string {
  return sha256Canonical(args);
}

export function createProposal(input: CreateProposalInput): Proposal {
  const args = { ...input.args };
  const proposal: Proposal = {
    id: input.id ?? crypto.randomUUID(),
    sessionId: input.sessionId,
    origin: input.origin,
    toolName: input.toolName,
    args,
    argsSha256: hashProposalArgs(args),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  if (input.parentProposalId) {
    proposal.parentProposalId = input.parentProposalId;
  }
  return proposal;
}
