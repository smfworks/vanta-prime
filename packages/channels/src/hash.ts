import crypto from "node:crypto";

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value);
}

export function hashChannelSendArgs(args: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(args));
}
