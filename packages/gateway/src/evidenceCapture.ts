import {
  scrubSecrets,
  type AuditLog,
  type PolicyEngine,
} from "@vanta-prime/policy";
import {
  classifyFailure,
  type EvidenceRecord,
  type EvidenceRecordInput,
  type EvidenceSource,
  type EvidenceStore,
  type FailureClass,
} from "@vanta-prime/verify";

export interface EvidenceCaptureServices {
  store: EvidenceStore;
  policy: PolicyEngine;
  audit: AuditLog;
}

export interface CaptureFailureEvidenceInput extends EvidenceRecordInput {
  toolName?: string;
}

export function createPolicyScrubber(
  policy: PolicyEngine,
  input: { sessionId: string; agentId: string; toolName: string }
): (text: string) => Promise<string> {
  return async (text: string) => {
    const redacted = await policy.redactOutput(
      {
        agentId: input.agentId,
        sessionId: input.sessionId,
        toolName: input.toolName,
        args: {},
        backend: "local",
        regulatoryMode: policy.getSettings().regulatory.enabled,
      },
      text
    );
    return scrubSecrets(redacted.output);
  };
}

function recentAuditRefs(audit: AuditLog): EvidenceRecordInput["auditRefs"] {
  return audit.tail(12).map((event) => ({
    seq: event.id,
    hash: event.entryHash,
    event: event.code ?? event.hookId,
  }));
}

export async function captureFailureEvidence(
  services: EvidenceCaptureServices,
  input: CaptureFailureEvidenceInput
): Promise<EvidenceRecord> {
  const toolName = input.toolName ?? "evidence";
  const record = await services.store.record(
    {
      source: input.source,
      sessionId: input.sessionId,
      runId: input.runId,
      agentId: input.agentId,
      failureClass: input.failureClass,
      summary: input.summary,
      auditRefs: input.auditRefs ?? recentAuditRefs(services.audit),
      artifactHashes: input.artifactHashes,
      trajectoryExcerpts: input.trajectoryExcerpts,
    },
    createPolicyScrubber(services.policy, {
      sessionId: input.sessionId,
      agentId: input.agentId,
      toolName,
    })
  );

  services.audit.append({
    sessionId: input.sessionId,
    agentId: input.agentId,
    toolName,
    hookId: "evidence",
    outcome: "block",
    code: "EVIDENCE_RECORDED",
    reason: JSON.stringify({
      evidenceId: record.evidenceId,
      evidenceSha256: record.evidenceSha256,
      failureClass: record.failureClass ?? null,
      source: record.source,
    }),
    evidenceSha256: record.evidenceSha256,
  });
  return record;
}

export function sourceForFailure(input: {
  source?: EvidenceSource;
  status?: string;
  code?: string;
}): EvidenceSource {
  if (input.source) return input.source;
  if (input.status === "POST_CHECK_FAIL" || input.status === "post_check_fail") {
    return "post_check_fail";
  }
  if (input.status === "VERIFY_FAIL" || input.code === "VERIFY_FAIL") {
    return "verify_fail";
  }
  return "tool_error";
}

export function classifyCapturedFailure(input: {
  code?: string;
  reason?: string;
  status?: string;
  failureClass?: FailureClass;
}): FailureClass {
  if (input.failureClass) return input.failureClass;
  return classifyFailure(input);
}
