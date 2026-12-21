import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PluginError } from "./errors.js";
import {
  PLUGIN_MANIFEST_FILENAME,
  readPluginManifestFile,
  resolveConfinedEntry,
  type PluginManifest,
} from "./manifest.js";

export interface PluginIntegrityResult {
  ok: boolean;
  expected: string;
  actual: string;
  entryPath: string;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

/**
 * Deterministic SHA-256 of the plugin entry file. The digest is what
 * `integrity.sha256` in vanta-plugin.json must match.
 */
export function computePluginIntegrity(
  pluginDir: string,
  entry?: string
): string {
  const manifest = entry ? null : readPluginManifestFile(pluginDir);
  const entryRel = entry ?? manifest!.entry;
  const entryPath = resolveConfinedEntry(pluginDir, entryRel);
  return sha256File(entryPath);
}

export function verifyPluginIntegrity(
  pluginDir: string,
  manifest?: PluginManifest
): PluginIntegrityResult {
  const resolvedManifest = manifest ?? readPluginManifestFile(pluginDir);
  const entryPath = resolveConfinedEntry(pluginDir, resolvedManifest.entry);
  const actual = sha256File(entryPath);
  const expected = resolvedManifest.integrity.sha256.toLowerCase();
  return {
    ok: actual === expected,
    expected,
    actual,
    entryPath,
  };
}

export function assertPluginIntegrity(
  pluginDir: string,
  manifest?: PluginManifest
): PluginIntegrityResult {
  const result = verifyPluginIntegrity(pluginDir, manifest);
  if (!result.ok) {
    throw new PluginError(
      "PLUGIN_INTEGRITY_MISMATCH",
      `Plugin integrity mismatch for entry '${path.basename(result.entryPath)}': expected ${result.expected}, got ${result.actual}.`
    );
  }
  return result;
}

export function pluginManifestPath(pluginDir: string): string {
  return path.join(pluginDir, PLUGIN_MANIFEST_FILENAME);
}
