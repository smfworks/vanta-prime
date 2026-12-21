import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditLog } from "@vanta-prime/policy";
import { canonicalJson, sha256Canonical, sha256Hex } from "./canonical.js";
import { extensionForMime, isAllowedMimeType, isArtifactKind } from "./mime.js";
import {
  ARTIFACT_CREATED_CODE,
  ARTIFACT_VERIFY_FAILED,
  type ArtifactKind,
  type ArtifactListItem,
  type ArtifactProvenanceSidecar,
  type ArtifactRecord,
  type ArtifactVerifyResult,
  type ArtifactWriteInput,
} from "./types.js";

const ARTIFACT_ID = /^art_[a-f0-9]{16}$/;

export interface ArtifactStoreOptions {
  workspaceRoot: string;
  audit: AuditLog;
}

interface SidecarHashPayload {
  artifactId: string;
  artifactSha256: string;
  mimeType: string;
  byteLength: number;
  kind: ArtifactKind;
  providerId: string;
  model: string;
  promptSha256: string;
  inputArtifactSha256s?: string[];
  createdAt: string;
  runId?: string;
  sessionId?: string;
}

function sidecarHashPayload(
  sidecar: Pick<
    ArtifactProvenanceSidecar,
    | "artifactId"
    | "artifactSha256"
    | "mimeType"
    | "byteLength"
    | "kind"
    | "providerId"
    | "model"
    | "promptSha256"
    | "inputArtifactSha256s"
    | "createdAt"
    | "runId"
    | "sessionId"
  >
): SidecarHashPayload {
  return {
    artifactId: sidecar.artifactId,
    artifactSha256: sidecar.artifactSha256,
    mimeType: sidecar.mimeType,
    byteLength: sidecar.byteLength,
    kind: sidecar.kind,
    providerId: sidecar.providerId,
    model: sidecar.model,
    promptSha256: sidecar.promptSha256,
    ...(sidecar.inputArtifactSha256s && sidecar.inputArtifactSha256s.length > 0
      ? { inputArtifactSha256s: sidecar.inputArtifactSha256s }
      : {}),
    createdAt: sidecar.createdAt,
    ...(sidecar.runId ? { runId: sidecar.runId } : {}),
    ...(sidecar.sessionId ? { sessionId: sidecar.sessionId } : {}),
  };
}

function atomicWrite(filePath: string, data: Buffer | string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function parseSidecar(raw: string): ArtifactProvenanceSidecar | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<ArtifactProvenanceSidecar>;
    if (
      typeof parsed.artifactId !== "string" ||
      typeof parsed.artifactSha256 !== "string" ||
      typeof parsed.sidecarSha256 !== "string" ||
      typeof parsed.mimeType !== "string" ||
      typeof parsed.byteLength !== "number" ||
      !isArtifactKind(parsed.kind) ||
      typeof parsed.providerId !== "string" ||
      typeof parsed.model !== "string" ||
      typeof parsed.promptSha256 !== "string" ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.auditEntryHash !== "string" ||
      typeof parsed.auditSeq !== "number"
    ) {
      return undefined;
    }
    return parsed as ArtifactProvenanceSidecar;
  } catch {
    return undefined;
  }
}

export class ArtifactStore {
  readonly rootDir: string;

  constructor(private readonly options: ArtifactStoreOptions) {
    this.rootDir = path.resolve(options.workspaceRoot, ".vanta", "artifacts");
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
  }

  artifactPath(artifactId: string, mimeType: string): string {
    this.assertArtifactId(artifactId);
    return path.join(this.rootDir, `${artifactId}.${extensionForMime(mimeType)}`);
  }

  sidecarPath(artifactId: string): string {
    this.assertArtifactId(artifactId);
    return path.join(this.rootDir, `${artifactId}.provenance.json`);
  }

  write(input: ArtifactWriteInput): ArtifactRecord {
    if (!isArtifactKind(input.kind)) {
      throw new Error(`Unsupported artifact kind '${String(input.kind)}'.`);
    }
    if (!isAllowedMimeType(input.kind, input.mimeType)) {
      throw new Error(
        `MIME type '${input.mimeType}' is not allowed for kind '${input.kind}'.`
      );
    }
    if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0) {
      throw new Error("Artifact bytes must be a non-empty buffer.");
    }

    const artifactSha256 = sha256Hex(input.bytes);
    const artifactId = `art_${artifactSha256.slice(0, 16)}`;
    const createdAt = new Date().toISOString();
    const promptSha256 = sha256Hex(input.prompt);
    const hashPayload = sidecarHashPayload({
      artifactId,
      artifactSha256,
      mimeType: input.mimeType,
      byteLength: input.bytes.length,
      kind: input.kind,
      providerId: input.providerId,
      model: input.model,
      promptSha256,
      inputArtifactSha256s: input.inputArtifactSha256s,
      createdAt,
      runId: input.runId,
      sessionId: input.sessionId,
    });
    const sidecarSha256 = sha256Canonical(hashPayload);
    const bindingSha256 = sha256Canonical({ artifactSha256, sidecarSha256 });

    const artifactFile = this.artifactPath(artifactId, input.mimeType);
    const sidecarFile = this.sidecarPath(artifactId);
    atomicWrite(artifactFile, input.bytes);

    const auditRow = this.options.audit.append({
      sessionId: input.sessionId ?? "media",
      agentId: input.agentId ?? "media",
      toolName: "media.generate",
      hookId: "artifact",
      outcome: "allow",
      code: ARTIFACT_CREATED_CODE,
      reason: canonicalJson({
        artifactId,
        artifactSha256,
        sidecarSha256,
      }),
      evidenceSha256: bindingSha256,
    });

    const provenance: ArtifactProvenanceSidecar = {
      ...hashPayload,
      sidecarSha256,
      auditEntryHash: auditRow.entryHash,
      auditSeq: auditRow.id,
    };
    atomicWrite(sidecarFile, `${canonicalJson(provenance)}\n`);

    return {
      artifactId,
      path: artifactFile,
      sidecarPath: sidecarFile,
      mimeType: input.mimeType,
      byteLength: input.bytes.length,
      kind: input.kind,
      artifactSha256,
      sidecarSha256,
      provenance,
    };
  }

  list(): ArtifactListItem[] {
    if (!fs.existsSync(this.rootDir)) return [];
    const items: ArtifactListItem[] = [];
    for (const name of fs.readdirSync(this.rootDir)) {
      if (!name.endsWith(".provenance.json")) continue;
      const artifactId = name.slice(0, -".provenance.json".length);
      if (!ARTIFACT_ID.test(artifactId)) continue;
      const sidecar = this.readSidecar(artifactId);
      if (!sidecar) continue;
      items.push({
        artifactId: sidecar.artifactId,
        kind: sidecar.kind,
        mimeType: sidecar.mimeType,
        byteLength: sidecar.byteLength,
        artifactSha256: sidecar.artifactSha256,
        sidecarSha256: sidecar.sidecarSha256,
        createdAt: sidecar.createdAt,
        providerId: sidecar.providerId,
        model: sidecar.model,
        ...(sidecar.sessionId ? { sessionId: sidecar.sessionId } : {}),
        ...(sidecar.runId ? { runId: sidecar.runId } : {}),
      });
    }
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(artifactId: string): ArtifactRecord | undefined {
    this.assertArtifactId(artifactId);
    const sidecar = this.readSidecar(artifactId);
    if (!sidecar) return undefined;
    const artifactFile = this.findArtifactFile(artifactId, sidecar.mimeType);
    if (!artifactFile || !fs.existsSync(artifactFile)) return undefined;
    return {
      artifactId,
      path: artifactFile,
      sidecarPath: this.sidecarPath(artifactId),
      mimeType: sidecar.mimeType,
      byteLength: sidecar.byteLength,
      kind: sidecar.kind,
      artifactSha256: sidecar.artifactSha256,
      sidecarSha256: sidecar.sidecarSha256,
      provenance: sidecar,
    };
  }

  verifyArtifact(artifactId: string): ArtifactVerifyResult {
    const fail = (reason: string): ArtifactVerifyResult => ({
      ok: false,
      artifactId,
      reason: `${ARTIFACT_VERIFY_FAILED}: ${reason}`,
    });

    try {
      this.assertArtifactId(artifactId);
    } catch (err: unknown) {
      return fail(err instanceof Error ? err.message : "Invalid artifact id.");
    }

    const chain = this.options.audit.verifyChain();
    if (!chain.ok) {
      return fail("Audit chain verification failed.");
    }

    const sidecarFile = this.sidecarPath(artifactId);
    if (!fs.existsSync(sidecarFile)) {
      return fail("Provenance sidecar is missing.");
    }

    let sidecarRaw: string;
    try {
      sidecarRaw = fs.readFileSync(sidecarFile, "utf8");
    } catch {
      return fail("Provenance sidecar could not be read.");
    }
    const sidecar = parseSidecar(sidecarRaw);
    if (!sidecar) {
      return fail("Provenance sidecar is invalid.");
    }
    if (sidecar.artifactId !== artifactId) {
      return fail("Provenance sidecar artifactId does not match.");
    }

    const artifactFile = this.findArtifactFile(artifactId, sidecar.mimeType);
    if (!artifactFile || !fs.existsSync(artifactFile)) {
      return fail("Artifact file is missing.");
    }

    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(artifactFile);
    } catch {
      return fail("Artifact file could not be read.");
    }
    if (bytes.length === 0) {
      return fail("Artifact file is empty.");
    }

    const artifactSha256 = sha256Hex(bytes);
    if (artifactSha256 !== sidecar.artifactSha256) {
      return fail("Artifact bytes do not match artifactSha256.");
    }
    if (bytes.length !== sidecar.byteLength) {
      return fail("Artifact byteLength does not match the sidecar.");
    }
    if (!isAllowedMimeType(sidecar.kind, sidecar.mimeType)) {
      return fail("Sidecar MIME type is not allowed for the artifact kind.");
    }

    const recomputedSidecarSha256 = sha256Canonical(sidecarHashPayload(sidecar));
    if (recomputedSidecarSha256 !== sidecar.sidecarSha256) {
      return fail("Provenance sidecar hash does not match sidecarSha256.");
    }

    const bindingSha256 = sha256Canonical({
      artifactSha256: sidecar.artifactSha256,
      sidecarSha256: sidecar.sidecarSha256,
    });
    const match = this.options.audit.listAll().find((entry) => {
      if (entry.code !== ARTIFACT_CREATED_CODE) return false;
      if (entry.id !== sidecar.auditSeq) return false;
      if (entry.entryHash !== sidecar.auditEntryHash) return false;
      if (entry.evidenceSha256 !== bindingSha256) return false;
      if (!entry.reason) return false;
      try {
        const reason = JSON.parse(entry.reason) as {
          artifactId?: string;
          artifactSha256?: string;
          sidecarSha256?: string;
        };
        return (
          reason.artifactId === artifactId &&
          reason.artifactSha256 === sidecar.artifactSha256 &&
          reason.sidecarSha256 === sidecar.sidecarSha256
        );
      } catch {
        return false;
      }
    });
    if (!match) {
      return fail("Artifact is not bound to a matching AuditLog entry.");
    }

    return {
      ok: true,
      artifactId,
      artifactSha256: sidecar.artifactSha256,
      sidecarSha256: sidecar.sidecarSha256,
      auditEntryHash: sidecar.auditEntryHash,
      auditSeq: sidecar.auditSeq,
    };
  }

  private readSidecar(artifactId: string): ArtifactProvenanceSidecar | undefined {
    const sidecarFile = this.sidecarPath(artifactId);
    if (!fs.existsSync(sidecarFile)) return undefined;
    try {
      return parseSidecar(fs.readFileSync(sidecarFile, "utf8"));
    } catch {
      return undefined;
    }
  }

  private findArtifactFile(artifactId: string, mimeType: string): string | undefined {
    const preferred = this.artifactPath(artifactId, mimeType);
    if (fs.existsSync(preferred)) return preferred;
    if (!fs.existsSync(this.rootDir)) return undefined;
    const match = fs
      .readdirSync(this.rootDir)
      .find(
        (name) =>
          name.startsWith(`${artifactId}.`) && !name.endsWith(".provenance.json")
      );
    return match ? path.join(this.rootDir, match) : undefined;
  }

  private assertArtifactId(artifactId: string): void {
    if (!ARTIFACT_ID.test(artifactId)) {
      throw new Error("artifactId must match art_<16 hex chars>.");
    }
  }
}
