import { TINY_PNG, sniffMimeType } from "./mime.js";
import type { ArtifactKind } from "./types.js";

export interface DecodedMedia {
  bytes: Buffer;
  mimeType: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function decodeBase64(value: string): Buffer | undefined {
  const trimmed = value.trim();
  const dataUri = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
  const payload = dataUri ? dataUri[2]! : trimmed;
  try {
    const bytes = Buffer.from(payload, "base64");
    return bytes.length > 0 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function decodeMediaProviderResponse(
  value: unknown,
  kind: ArtifactKind,
  fallbackMime: string
): DecodedMedia {
  if (Buffer.isBuffer(value) && value.length > 0) {
    return { bytes: value, mimeType: sniffMimeType(value, fallbackMime) ?? fallbackMime };
  }

  const record = asRecord(value);
  if (!record) {
    throw new Error("Media provider returned an empty or invalid payload.");
  }

  if (record.ok === true && record.role === "media" && !record.data && !record.b64_json) {
    return { bytes: TINY_PNG, mimeType: kind === "image" ? "image/png" : fallbackMime };
  }

  const direct =
    (typeof record.b64_json === "string" && record.b64_json) ||
    (typeof record.base64 === "string" && record.base64) ||
    (typeof record.audio === "string" && record.audio);
  if (direct) {
    const bytes = decodeBase64(direct);
    if (!bytes) throw new Error("Media provider returned invalid base64.");
    const declared =
      typeof record.mimeType === "string"
        ? record.mimeType
        : typeof record.mime_type === "string"
          ? record.mime_type
          : fallbackMime;
    return { bytes, mimeType: sniffMimeType(bytes, declared) ?? declared };
  }

  const data = record.data;
  if (Array.isArray(data) && data.length > 0) {
    const first = asRecord(data[0]);
    if (first) {
      return decodeMediaProviderResponse(first, kind, fallbackMime);
    }
  }

  throw new Error("Media provider response did not include artifact bytes.");
}

export function defaultMimeForKind(kind: ArtifactKind): string {
  switch (kind) {
    case "image":
      return "image/png";
    case "audio":
      return "audio/wav";
    case "video":
      return "video/mp4";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}
