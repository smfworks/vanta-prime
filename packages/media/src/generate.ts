import path from "node:path";
import {
  ProviderRegistry,
  invokeRoleHttp,
  type ProviderRegistryOptions,
} from "@vanta-prime/backends";
import {
  assertDeclaredOutboundHost,
  type AuditLog,
  type PolicyEngine,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import type { Verifier } from "@vanta-prime/verify";
import { decodeMediaProviderResponse, defaultMimeForKind } from "./decode.js";
import { isAllowedMimeType, isArtifactKind, sniffMimeType } from "./mime.js";
import type { ArtifactStore } from "./store.js";
import type { ArtifactKind, ArtifactRecord } from "./types.js";

export const MEDIA_GENERATE_CAPABILITY = "media.generate" as const;

export interface MediaGenerateRequest {
  prompt: string;
  kind?: ArtifactKind;
  mimeType?: string;
  model?: string;
  sessionId?: string;
  agentId?: string;
  runId?: string;
  inputArtifactSha256s?: string[];
}

export interface MediaGenerateApproval {
  (
    request: {
      toolName: string;
      args: Record<string, unknown>;
      summary: string;
      riskLevel: "medium" | "high";
    }
  ): Promise<boolean>;
}

export interface MediaGenerateServiceOptions {
  workspaceRoot: string;
  settings: () => VantaSecuritySettings;
  policy: PolicyEngine;
  audit: AuditLog;
  store: ArtifactStore;
  registry: () => ProviderRegistry;
  verifier?: Verifier;
  isLockdown?: () => boolean;
  requestApproval?: MediaGenerateApproval;
  fetch?: typeof fetch;
  homeDir?: string;
  registryOptions?: ProviderRegistryOptions;
}

export interface MediaGenerateResult {
  ok: true;
  artifact: ArtifactRecord;
  providerId: string;
  model: string;
}

export class MediaGenerateError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MediaGenerateError";
    this.code = code;
  }
}

export class MediaGenerateService {
  constructor(private readonly options: MediaGenerateServiceOptions) {}

  async generate(
    request: MediaGenerateRequest,
    extras: { approvalSatisfied?: boolean; skipPolicy?: boolean } = {}
  ): Promise<MediaGenerateResult> {
    if (this.options.isLockdown?.()) {
      throw new MediaGenerateError(
        "INTEGRITY_LOCKDOWN",
        "INTEGRITY_LOCKDOWN: media.generate is blocked."
      );
    }

    const prompt = request.prompt?.trim() ?? "";
    if (!prompt) {
      throw new MediaGenerateError("MEDIA_PROMPT_REQUIRED", "prompt is required.");
    }
    const kind: ArtifactKind = request.kind ?? "image";
    if (!isArtifactKind(kind)) {
      throw new MediaGenerateError("MEDIA_KIND_INVALID", "kind must be image, audio, or video.");
    }

    const args = {
      prompt,
      kind,
      ...(request.mimeType ? { mimeType: request.mimeType } : {}),
      ...(request.model ? { model: request.model } : {}),
    };

    if (!extras.skipPolicy) {
      const verdict = await this.options.policy.evaluate({
        agentId: request.agentId ?? "operator",
        sessionId: request.sessionId ?? "gateway",
        toolName: "media_generate",
        requiredCapability: MEDIA_GENERATE_CAPABILITY,
        args,
        backend: "local",
        regulatoryMode: this.options.settings().regulatory.enabled,
      }, { approvalSatisfied: extras.approvalSatisfied === true });

      if (verdict.action === "block") {
        throw new MediaGenerateError(
          verdict.blockedBy?.code ?? "CAPABILITY_DISABLED",
          verdict.blockedBy?.reason ?? "media.generate is denied."
        );
      }
      if (verdict.action === "require_approval") {
        if (!this.options.requestApproval) {
          throw new MediaGenerateError(
            "APPROVAL_REQUIRED",
            "media.generate requires operator approval."
          );
        }
        const approved = await this.options.requestApproval({
          toolName: "media_generate",
          args,
          summary: verdict.approval?.summary ?? "Approve media generation",
          riskLevel: verdict.approval?.riskLevel === "high" ? "high" : "medium",
        });
        if (!approved) {
          throw new MediaGenerateError("APPROVAL_DENIED", "Media generation was not approved.");
        }
      }
    } else {
      const mode = this.options.settings().capabilities[MEDIA_GENERATE_CAPABILITY];
      if (!mode?.enabled) {
        throw new MediaGenerateError(
          "CAPABILITY_DISABLED",
          "Capability media.generate is OFF."
        );
      }
    }

    const registry = this.options.registry();
    const chain = registry.chainFor("media");
    if (chain.length === 0) {
      throw new MediaGenerateError(
        "PROVIDER_ROLE_UNAVAILABLE",
        "No provider is configured for role 'media'."
      );
    }

    for (const providerId of chain) {
      const provider = registry.get(providerId);
      if (!provider || provider.kind === "mock") continue;
      try {
        assertDeclaredOutboundHost(provider.baseUrl, provider.declaredHosts, provider.id);
        registry.assertDeclaredHost(provider, provider.baseUrl);
      } catch (err: unknown) {
        throw new MediaGenerateError(
          "UNDECLARED_OUTBOUND_HOST",
          err instanceof Error ? err.message : "Undeclared outbound host."
        );
      }
    }

    const invoked = await invokeRoleHttp(
      registry,
      "media",
      {
        prompt,
        model: request.model,
        kind,
      },
      {
        fetch: this.options.fetch,
        lockdown: this.options.isLockdown?.() ?? false,
        audit: this.options.audit,
        sessionId: request.sessionId,
        agentId: request.agentId,
      }
    );

    const answeredBy = invoked.receipt.answeredBy;
    if (!answeredBy) {
      throw new MediaGenerateError(
        "PROVIDER_FALLBACK_EXHAUSTED",
        "Media provider invocation failed."
      );
    }
    const provider = registry.get(answeredBy);
    const model = request.model ?? provider?.model ?? "unknown";
    const fallbackMime = request.mimeType ?? defaultMimeForKind(kind);
    const decoded = decodeMediaProviderResponse(invoked.value, kind, fallbackMime);
    const mimeType = sniffMimeType(decoded.bytes, decoded.mimeType) ?? decoded.mimeType;
    if (!isAllowedMimeType(kind, mimeType)) {
      throw new MediaGenerateError(
        "MEDIA_MIME_DENIED",
        `MIME type '${mimeType}' is not allowed for kind '${kind}'.`
      );
    }

    const artifact = this.options.store.write({
      bytes: decoded.bytes,
      mimeType,
      kind,
      providerId: answeredBy,
      model,
      prompt,
      inputArtifactSha256s: request.inputArtifactSha256s,
      runId: request.runId,
      sessionId: request.sessionId,
      agentId: request.agentId,
    });

    await this.postCheck(artifact);
    return { ok: true, artifact, providerId: answeredBy, model };
  }

  async postCheck(artifact: ArtifactRecord): Promise<void> {
    const verified = this.options.store.verifyArtifact(artifact.artifactId);
    if (!verified.ok) {
      throw new MediaGenerateError(
        "VERIFY_FAIL",
        verified.reason ?? "Artifact verification failed."
      );
    }
    if (artifact.byteLength <= 0) {
      throw new MediaGenerateError("VERIFY_FAIL", "Generated artifact is empty.");
    }
    if (!isAllowedMimeType(artifact.kind, artifact.mimeType)) {
      throw new MediaGenerateError("VERIFY_FAIL", "Generated artifact MIME type is not allowed.");
    }

    if (this.options.verifier) {
      const artifactRel = path.relative(this.options.workspaceRoot, artifact.path);
      const sidecarRel = path.relative(this.options.workspaceRoot, artifact.sidecarPath);
      const post = await this.options.verifier.postCheck({
        path: artifactRel,
        workspaceRoot: this.options.workspaceRoot,
        checks: ["exists", "nonEmpty", "sha256", "expectedSha256"],
        expectedSha256: artifact.artifactSha256,
        maxBytes: 16 * 1024 * 1024,
      });
      if (!post.ok) {
        throw new MediaGenerateError("VERIFY_FAIL", post.summary);
      }
      const sidecar = await this.options.verifier.postCheck({
        path: sidecarRel,
        workspaceRoot: this.options.workspaceRoot,
        checks: ["exists", "nonEmpty", "jsonSchema"],
        jsonSchema: {
          type: "object",
          required: ["artifactId", "artifactSha256", "sidecarSha256", "mimeType"],
        },
      });
      if (!sidecar.ok) {
        throw new MediaGenerateError("VERIFY_FAIL", sidecar.summary);
      }
    }
  }
}
