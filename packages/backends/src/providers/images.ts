import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_IMAGE_MIME_TYPES,
  DEFAULT_MAX_IMAGE_BYTES,
  confineToWorkspace,
} from "@vanta-prime/policy";
import {
  PROVIDER_IMAGE_INVALID,
  ProviderRegistryError,
} from "./errors.js";

export interface ImageInputLimits {
  maxImageBytes?: number;
  allowedMimeTypes?: readonly string[];
}

export interface ValidatedImage {
  mimeType: string;
  bytes: Buffer;
  byteSize: number;
  imageSha256: string;
  source: "path" | "dataUri";
  path?: string;
}

export interface ImageAuditRecord {
  imageSha256: string;
  mimeType: string;
  byteSize: number;
}

const DATA_URI =
  /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;

function limitsOf(limits: ImageInputLimits = {}): {
  maxImageBytes: number;
  allowedMimeTypes: readonly string[];
} {
  return {
    maxImageBytes: limits.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES,
    allowedMimeTypes: limits.allowedMimeTypes ?? DEFAULT_IMAGE_MIME_TYPES,
  };
}

function sniffMime(bytes: Buffer): string | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes.subarray(0, 3).toString("ascii") === "GIF" &&
    bytes.subarray(3, 6).toString("ascii").match(/^8[79]a$/)
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return undefined;
}

function mimeFromPath(filePath: string): string | undefined {
  switch (path.extname(filePath).toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    default:
      return undefined;
  }
}

function assertAllowed(
  mimeType: string,
  bytes: Buffer,
  limits: ImageInputLimits
): void {
  const resolved = limitsOf(limits);
  if (!resolved.allowedMimeTypes.includes(mimeType)) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      `Unsupported image MIME type '${mimeType}'.`,
      { fatal: true }
    );
  }
  if (bytes.byteLength > resolved.maxImageBytes) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      `Image exceeds max size of ${resolved.maxImageBytes} bytes.`,
      { fatal: true }
    );
  }
  const sniffed = sniffMime(bytes);
  if (!sniffed || sniffed !== mimeType) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      `Image bytes do not match declared MIME type '${mimeType}'.`,
      { fatal: true }
    );
  }
}

function finalize(
  mimeType: string,
  bytes: Buffer,
  source: ValidatedImage["source"],
  filePath?: string
): ValidatedImage {
  return {
    mimeType,
    bytes,
    byteSize: bytes.byteLength,
    imageSha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    source,
    ...(filePath ? { path: filePath } : {}),
  };
}

export function toImageAuditRecord(image: ValidatedImage): ImageAuditRecord {
  return {
    imageSha256: image.imageSha256,
    mimeType: image.mimeType,
    byteSize: image.byteSize,
  };
}

export function scrubImagePayloads(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.startsWith("data:image/") && value.includes(";base64,")) {
      return "[image payload redacted]";
    }
    return value.replace(
      /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g,
      "[image payload redacted]"
    );
  }
  if (Array.isArray(value)) return value.map((item) => scrubImagePayloads(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (
        (key === "dataUri" || key === "base64" || key === "imageBase64") &&
        typeof nested === "string"
      ) {
        out[key] = "[image payload redacted]";
        continue;
      }
      out[key] = scrubImagePayloads(nested);
    }
    return out;
  }
  return value;
}

export function validateImageDataUri(
  dataUri: string,
  limits: ImageInputLimits = {}
): ValidatedImage {
  const match = DATA_URI.exec(dataUri.trim());
  if (!match) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      "Image data URI must be a bounded base64 data URI.",
      { fatal: true }
    );
  }
  const mimeType = match[1]!.toLowerCase();
  const encoded = match[2]!.replace(/\s+/g, "");
  let bytes: Buffer;
  try {
    bytes = Buffer.from(encoded, "base64");
  } catch {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      "Image data URI base64 payload is invalid.",
      { fatal: true }
    );
  }
  if (bytes.byteLength === 0) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      "Image data URI decoded to an empty payload.",
      { fatal: true }
    );
  }
  assertAllowed(mimeType, bytes, limits);
  return finalize(mimeType, bytes, "dataUri");
}

export function validateImageFile(
  workspaceRoot: string,
  targetPath: string,
  blockedPathPatterns: readonly string[],
  limits: ImageInputLimits = {}
): ValidatedImage {
  const confined = confineToWorkspace(
    workspaceRoot,
    targetPath,
    blockedPathPatterns
  );
  if (!confined.ok) {
    throw new ProviderRegistryError(
      confined.code,
      confined.reason,
      { fatal: true }
    );
  }
  const declared = mimeFromPath(confined.resolved);
  if (!declared) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      "Image path must use a supported extension (.png, .jpg, .jpeg, .webp, .gif).",
      { fatal: true }
    );
  }
  const stat = fs.statSync(confined.resolved);
  if (!stat.isFile()) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      "Image path must be a regular file.",
      { fatal: true }
    );
  }
  const resolvedLimits = limitsOf(limits);
  if (stat.size > resolvedLimits.maxImageBytes) {
    throw new ProviderRegistryError(
      PROVIDER_IMAGE_INVALID,
      `Image exceeds max size of ${resolvedLimits.maxImageBytes} bytes.`,
      { fatal: true }
    );
  }
  const bytes = fs.readFileSync(confined.resolved);
  assertAllowed(declared, bytes, limits);
  return finalize(declared, bytes, "path", confined.resolved);
}

export function imageToDataUri(image: ValidatedImage): string {
  return `data:${image.mimeType};base64,${image.bytes.toString("base64")}`;
}
