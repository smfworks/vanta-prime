import {
  ARTIFACT_KINDS,
  DEFAULT_ALLOWED_MIME_TYPES,
  MIME_EXTENSION,
  type ArtifactKind,
} from "./types.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF_MAGIC = Buffer.from("GIF8");
const WEBP_RIFF = Buffer.from("RIFF");
const WEBP_WEBP = Buffer.from("WEBP");

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

export function extensionForMime(mimeType: string): string {
  return MIME_EXTENSION[mimeType] ?? "bin";
}

export function allowedMimeTypesFor(kind: ArtifactKind): readonly string[] {
  return DEFAULT_ALLOWED_MIME_TYPES[kind];
}

export function isAllowedMimeType(kind: ArtifactKind, mimeType: string): boolean {
  return allowedMimeTypesFor(kind).includes(mimeType);
}

export function sniffMimeType(bytes: Buffer, declared?: string): string | undefined {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_MAGIC)) return "image/png";
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(JPEG_MAGIC)) return "image/jpeg";
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(GIF_MAGIC)) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).equals(WEBP_RIFF) &&
    bytes.subarray(8, 12).equals(WEBP_WEBP)
  ) {
    return "image/webp";
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF") {
    const form = bytes.subarray(8, 12).toString("ascii");
    if (form === "WAVE") return "audio/wav";
  }
  if (bytes.length >= 3 && bytes.subarray(0, 3).toString("ascii") === "ID3") {
    return "audio/mpeg";
  }
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString("ascii") === "OggS") {
    return "audio/ogg";
  }
  if (bytes.length >= 8 && bytes.subarray(4, 8).toString("ascii") === "ftyp") {
    return "video/mp4";
  }
  if (declared && Object.prototype.hasOwnProperty.call(MIME_EXTENSION, declared)) {
    return declared;
  }
  return declared;
}

export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
