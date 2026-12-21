export const ARTIFACT_KINDS = ["image", "audio", "video"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ARTIFACT_CREATED_CODE = "ARTIFACT_CREATED";
export const ARTIFACT_VERIFY_FAILED = "ARTIFACT_VERIFY_FAILED";

export const DEFAULT_ALLOWED_MIME_TYPES: Record<ArtifactKind, readonly string[]> = {
  image: ["image/png", "image/jpeg", "image/webp", "image/gif"],
  audio: ["audio/wav", "audio/mpeg", "audio/ogg", "audio/webm"],
  video: ["video/mp4", "video/webm"],
};

export const MIME_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

export interface ArtifactProvenanceSidecar {
  artifactId: string;
  artifactSha256: string;
  sidecarSha256: string;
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
  auditEntryHash: string;
  auditSeq: number;
}

export interface ArtifactRecord {
  artifactId: string;
  path: string;
  sidecarPath: string;
  mimeType: string;
  byteLength: number;
  kind: ArtifactKind;
  artifactSha256: string;
  sidecarSha256: string;
  provenance: ArtifactProvenanceSidecar;
}

export interface ArtifactWriteInput {
  bytes: Buffer;
  mimeType: string;
  kind: ArtifactKind;
  providerId: string;
  model: string;
  prompt: string;
  inputArtifactSha256s?: string[];
  runId?: string;
  sessionId?: string;
  agentId?: string;
}

export interface ArtifactVerifyResult {
  ok: boolean;
  artifactId: string;
  reason?: string;
  artifactSha256?: string;
  sidecarSha256?: string;
  auditEntryHash?: string;
  auditSeq?: number;
}

export interface ArtifactListItem {
  artifactId: string;
  kind: ArtifactKind;
  mimeType: string;
  byteLength: number;
  artifactSha256: string;
  sidecarSha256: string;
  createdAt: string;
  providerId: string;
  model: string;
  sessionId?: string;
  runId?: string;
}
