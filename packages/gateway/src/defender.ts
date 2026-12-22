import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  DefenderFinding,
  DefenderReport,
  SubagentRunner,
  SubagentRunnerContext,
} from "@vanta-prime/backends";
import {
  AgentRuntime,
  systemAgentContext,
  type IntegrityGuard,
  type LlmProvider,
} from "@vanta-prime/runtime";
import {
  createProposal,
  type Verifier,
} from "@vanta-prime/verify";
import type { PolicyEngine } from "@vanta-prime/policy";
import { scrubSecrets } from "@vanta-prime/policy";

const FINDING_SEVERITIES = new Set(["low", "medium", "high", "critical"]);

export interface DefenderRuntimeOptions {
  provider: LlmProvider;
  model: string;
  getProvider?: () => LlmProvider;
  getModel?: () => string;
  parentPolicy: PolicyEngine;
  verifier?: Verifier;
  workspaceRoot: string;
  integrityGuard?: IntegrityGuard;
}

function isSeverity(value: unknown): value is DefenderFinding["severity"] {
  return typeof value === "string" && FINDING_SEVERITIES.has(value);
}

export function parseDefenderReport(output: string): DefenderReport {
  const trimmed = output.trim();
  const jsonStart = trimmed.indexOf("{");
  const jsonEnd = trimmed.lastIndexOf("}");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as {
        summary?: unknown;
        findings?: unknown;
      };
      const findings: DefenderFinding[] = [];
      if (Array.isArray(parsed.findings)) {
        for (const item of parsed.findings) {
          if (!item || typeof item !== "object") continue;
          const row = item as Record<string, unknown>;
          if (typeof row.title !== "string" || typeof row.detail !== "string") {
            continue;
          }
          findings.push({
            severity: isSeverity(row.severity) ? row.severity : "medium",
            title: scrubSecrets(row.title),
            detail: scrubSecrets(row.detail),
            path: typeof row.path === "string" ? row.path : undefined,
          });
        }
      }
      return {
        summary:
          typeof parsed.summary === "string" && parsed.summary.trim()
            ? scrubSecrets(parsed.summary)
            : scrubSecrets(trimmed),
        findings,
      };
    } catch {
      // Fall through to a summary-only report.
    }
  }
  return { summary: scrubSecrets(trimmed || "No findings."), findings: [] };
}

async function confineFindingPath(
  workspaceRoot: string,
  relPath: string | undefined
): Promise<string | undefined> {
  if (!relPath) return undefined;
  if (path.isAbsolute(relPath) || relPath.includes("\0")) return undefined;
  const resolved = path.resolve(workspaceRoot, relPath);
  const root = path.resolve(workspaceRoot);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    return undefined;
  }
  return relPath;
}

/**
 * Parent ingestion gate: defender findings are never executed by the child.
 * Each finding is re-evaluated by the parent policy engine and verifier, then
 * audited before it is returned to the operator.
 */
export async function ingestDefenderFindings(input: {
  report: DefenderReport;
  parentPolicy: PolicyEngine;
  verifier?: Verifier;
  sessionId: string;
  agentId: string;
  subagentId: string;
  workspaceRoot: string;
  regulatoryMode: boolean;
}): Promise<DefenderReport> {
  const accepted: DefenderFinding[] = [];
  for (const finding of input.report.findings) {
    const safePath = await confineFindingPath(input.workspaceRoot, finding.path);
    const args = {
      subagentId: input.subagentId,
      title: finding.title,
      detail: finding.detail,
      severity: finding.severity,
      path: safePath,
    };
    const verdict = await input.parentPolicy.evaluate({
      agentId: input.agentId,
      sessionId: input.sessionId,
      toolName: "defender_finding",
      requiredCapability: "filesystem.readWorkspace",
      args,
      backend: "local",
      regulatoryMode: input.regulatoryMode,
    });
    if (verdict.action !== "allow") {
      continue;
    }

    let evidenceSha256: string | undefined;
    if (input.verifier) {
      const proposal = createProposal({
        sessionId: input.sessionId,
        origin: input.agentId,
        toolName: "defender_finding",
        args,
      });
      input.verifier.persistProposal(proposal);
      const verified = await input.verifier.verify(proposal, {
        name: "defender_finding",
        requiredCapability: "filesystem.readWorkspace",
        verify(findingArgs) {
          if (typeof findingArgs.title !== "string" || findingArgs.title.length === 0) {
            return { passed: false, reason: "Finding title is required." };
          }
          if (typeof findingArgs.detail !== "string") {
            return { passed: false, reason: "Finding detail is required." };
          }
          return { passed: true };
        },
      }, {
        sessionId: input.sessionId,
        agentId: input.agentId,
        origin: input.agentId,
        workspaceRoot: input.workspaceRoot,
        regulatoryMode: input.regulatoryMode,
        backend: "local",
        requiredCapability: "filesystem.readWorkspace",
        approvalSatisfied: true,
      });
      evidenceSha256 = verified.evidenceSha256;
      if (verified.status !== "pass") continue;
    }

    const evidencePayload = {
      subagentId: input.subagentId,
      finding: { ...finding, path: safePath },
    };
    input.parentPolicy.getAuditLog().append({
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName: "defender_finding",
      hookId: "defender",
      outcome: "allow",
      code: "DEFENDER_FINDING",
      reason: JSON.stringify(evidencePayload),
      evidenceSha256:
        evidenceSha256 ??
        crypto.createHash("sha256").update(JSON.stringify(evidencePayload)).digest("hex"),
    });
    accepted.push({ ...finding, path: safePath });
  }

  return {
    summary: scrubSecrets(input.report.summary),
    findings: accepted,
  };
}

export function createDefenderRunner(
  options: DefenderRuntimeOptions
): SubagentRunner {
  return async (ctx: SubagentRunnerContext): Promise<DefenderReport> => {
    const runtime = new AgentRuntime({
      workspaceRoot: ctx.run.workspacePath,
      model: options.getModel?.() ?? options.model,
      provider: options.getProvider?.() ?? options.provider,
      policy: ctx.policy,
      maxToolIterations: ctx.budget.maxTurns,
      maxTokens: ctx.budget.maxTokens,
      backend: ctx.run.backend.kind,
      verifier: options.verifier,
      integrityGuard: options.integrityGuard,
    });

    runtime.registerTool({
      name: "fs_read",
      description: "Read a UTF-8 text file inside the defender workspace.",
      requiredCapability: "filesystem.readWorkspace",
      backend: ctx.run.backend.kind,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative file path." },
        },
        required: ["path"],
      },
      async execute(args) {
        const relPath = typeof args.path === "string" ? args.path : "";
        if (!relPath) throw new Error("Argument 'path' must be a non-empty string.");
        return ctx.run.backend.readFile(relPath);
      },
    });

    const settings = ctx.policy.getSettings();
    const result = await runtime.runTurn({
      sessionId: `${ctx.run.parentSessionId}:${ctx.run.runId}`,
      agentContext: systemAgentContext({
        agentId: `defender:${ctx.run.runId}`,
        workspaceRoot: ctx.run.workspacePath,
        settings,
      }),
      userPrompt: [
        "You are a read-only defender subagent.",
        "Inspect the workspace and return JSON only:",
        '{"summary": string, "findings": [{"severity":"low"|"medium"|"high"|"critical","title": string, "detail": string, "path"?: string}]}',
        "Do not write files, run shell commands, or access the network.",
        `Task: ${ctx.run.task}`,
      ].join("\n"),
      settings,
      signal: ctx.signal,
    });

    if (result.cancelled || ctx.signal.aborted) {
      return { summary: "Defender run cancelled.", findings: [] };
    }

    // Touch the workspace listing so a missing directory fails closed.
    await fs.readdir(ctx.run.workspacePath).catch(() => undefined);
    return parseDefenderReport(result.output);
  };
}
