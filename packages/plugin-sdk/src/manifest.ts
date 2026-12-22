import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  EMPTY_PERMISSIONS,
  computePluginIntegrity,
  parsePluginManifest,
  type PluginContributes,
  type PluginManifest,
  type PluginPermissions,
  type PluginRuntime,
} from "@vanta-prime/plugins";

export interface CreatePluginManifestInput {
  id: string;
  version?: string;
  vantaApi?: string;
  entry?: string;
  runtime?: PluginRuntime;
  contributes?: PluginContributes;
  permissions?: Partial<PluginPermissions>;
  /** Raw entry bytes or text used to compute integrity.sha256. */
  entryContents?: string | Buffer;
  /** Existing plugin directory whose entry file is hashed. */
  pluginDir?: string;
  integritySha256?: string;
}

/**
 * Deterministic SHA-256 helper for plugin entry files or in-memory contents.
 */
export function computeIntegritySha256(
  input: string | Buffer | { pluginDir: string; entry?: string }
): string {
  if (typeof input === "string" || Buffer.isBuffer(input)) {
    return crypto.createHash("sha256").update(input).digest("hex");
  }
  if (input.entry) {
    const entryPath = path.resolve(input.pluginDir, input.entry);
    return crypto.createHash("sha256").update(fs.readFileSync(entryPath)).digest("hex");
  }
  return computePluginIntegrity(input.pluginDir);
}

export function createPluginManifest(
  input: CreatePluginManifestInput
): PluginManifest {
  const entry = input.entry ?? "dist/main.js";
  let sha256 = input.integritySha256?.toLowerCase();
  if (!sha256 && input.entryContents !== undefined) {
    sha256 = computeIntegritySha256(input.entryContents);
  }
  if (!sha256 && input.pluginDir) {
    sha256 = computeIntegritySha256({ pluginDir: input.pluginDir, entry });
  }
  if (!sha256) {
    throw new Error(
      "createPluginManifest requires entryContents, pluginDir, or integritySha256."
    );
  }

  return parsePluginManifest({
    id: input.id,
    version: input.version ?? "0.1.0",
    vantaApi: input.vantaApi ?? "^1.0.0",
    entry,
    runtime: input.runtime ?? "process",
    contributes: input.contributes,
    permissions: {
      ...EMPTY_PERMISSIONS,
      ...input.permissions,
      capabilities: input.permissions?.capabilities ?? [],
      network: input.permissions?.network ?? [],
      secrets: input.permissions?.secrets ?? [],
      filesystem: input.permissions?.filesystem ?? "none",
    },
    integrity: { sha256 },
  });
}
