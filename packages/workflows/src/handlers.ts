import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { confineToWorkspace, type AuditLog } from "@vanta-prime/policy";
import type { SnapshotStore } from "@vanta-prime/verify";
import { sha256Canonical } from "./canonical.js";
import type { WorkflowStepKind } from "./types.js";

export interface WorkflowHandlerContext {
  checkPath?: (path: string) => void;
  kind: WorkflowStepKind;
  inputs: Record<string, unknown>;
  workflowInputs: Record<string, unknown>;
  priorOutputs: Record<string, unknown>;
  workspaceRoot: string;
  executionRoot?: string;
  blockedPathPatterns: readonly string[];
  sessionId: string;
  agentId: string;
  snapshots?: SnapshotStore;
  audit?: AuditLog;
  signal?: AbortSignal;
}

export interface WorkflowHandlerResult {
  output: unknown;
  tokensUsed?: number;
}

export type WorkflowStepHandler = (
  ctx: WorkflowHandlerContext
) => Promise<WorkflowHandlerResult> | WorkflowHandlerResult;

function requireString(inputs: Record<string, unknown>, key: string): string {
  const value = inputs[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Step input '${key}' must be a non-empty string.`);
  }
  return value;
}

function confinedPath(
  workspaceRoot: string,
  target: string,
  blockedPathPatterns: readonly string[]
): string {
  const result = confineToWorkspace(workspaceRoot, target, blockedPathPatterns);
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return result.resolved;
}

export const echoHandler: WorkflowStepHandler = (ctx) => {
  return { output: { ...ctx.inputs }, tokensUsed: 0 };
};

export const hashHandler: WorkflowStepHandler = (ctx) => {
  return {
    output: {
      sha256: sha256Canonical(ctx.inputs),
      value: ctx.inputs,
    },
    tokensUsed: 0,
  };
};

export const fsReadHandler: WorkflowStepHandler = (ctx) => {
  const target = requireString(ctx.inputs, "path");
  ctx.checkPath?.(target);
  const resolved = confinedPath(
    ctx.executionRoot ?? ctx.workspaceRoot,
    target,
    ctx.blockedPathPatterns
  );
  const content = fs.readFileSync(resolved, "utf8");
  return {
    output: {
      path: target,
      content,
      sha256: crypto.createHash("sha256").update(content, "utf8").digest("hex"),
    },
    tokensUsed: 0,
  };
};

export const fsWriteHandler: WorkflowStepHandler = (ctx) => {
  const target = requireString(ctx.inputs, "path");
  ctx.checkPath?.(target);
  const content = ctx.inputs.content;
  if (typeof content !== "string") {
    throw new Error("Step input 'content' must be a string.");
  }
  const resolved = confinedPath(
    ctx.executionRoot ?? ctx.workspaceRoot,
    target,
    ctx.blockedPathPatterns
  );
  const before = fs.existsSync(resolved) ? fs.readFileSync(resolved) : null;
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content, "utf8");
  ctx.snapshots?.takeSnapshot({
    path: target,
    beforeContent: before,
    afterContent: content,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    toolName: "workflow.fs.write",
  });
  return {
    output: {
      path: target,
      sha256: crypto.createHash("sha256").update(content, "utf8").digest("hex"),
      bytes: Buffer.byteLength(content, "utf8"),
    },
    tokensUsed: 0,
  };
};

export function defaultHandlers(): Record<WorkflowStepKind, WorkflowStepHandler> {
  return {
    echo: echoHandler,
    hash: hashHandler,
    "fs.read": fsReadHandler,
    "fs.write": fsWriteHandler,
  };
}
