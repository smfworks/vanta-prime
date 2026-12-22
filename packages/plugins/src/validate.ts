import fs from "node:fs";
import path from "node:path";
import {
  PLUGIN_ERROR_CODES,
  PluginError,
  isPluginError,
  type PluginErrorCode,
} from "./errors.js";
import { assertPluginIntegrity, type PluginIntegrityResult } from "./integrity.js";
import {
  PLUGIN_MANIFEST_FILENAME,
  readPluginManifestFile,
  resolveConfinedEntry,
  type PluginManifest,
} from "./manifest.js";
import { checkVantaApiRange } from "./semver.js";

export interface ValidatePluginDirOptions {
  bundled?: boolean;
  requireIntegrity?: boolean;
}

export interface PluginValidationSuccess {
  ok: true;
  pluginDir: string;
  manifest: PluginManifest;
  integrity: PluginIntegrityResult;
  bundled: boolean;
}

export interface PluginValidationFailure {
  ok: false;
  pluginDir: string;
  code: string;
  errors: string[];
}

export type PluginValidationResult =
  | PluginValidationSuccess
  | PluginValidationFailure;

export function assertRuntimeAllowed(
  manifest: PluginManifest,
  bundled: boolean
): void {
  if (manifest.runtime === "in-process" && !bundled) {
    throw new PluginError(
      "PLUGIN_IN_PROCESS_FORBIDDEN",
      `Plugin '${manifest.id}' requested runtime 'in-process', which is only allowed for bundled first-party plugins.`
    );
  }
}

export function validatePluginDir(
  pluginDir: string,
  options: ValidatePluginDirOptions = {}
): PluginValidationResult {
  const resolved = path.resolve(pluginDir);
  const bundled = options.bundled === true;
  const requireIntegrity = options.requireIntegrity !== false;
  const errors: string[] = [];
  let code = "PLUGIN_INVALID_MANIFEST";

  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new PluginError(
        "PLUGIN_INVALID_MANIFEST",
        `Plugin directory does not exist: ${resolved}`
      );
    }
    const manifest = readPluginManifestFile(resolved);
    const api = checkVantaApiRange(manifest.vantaApi);
    if (!api.ok) {
      const malformed = /invalid|empty|required|unsupported/i.test(api.reason ?? "");
      throw new PluginError(
        malformed ? "PLUGIN_INVALID_MANIFEST" : "PLUGIN_API_INCOMPATIBLE",
        api.reason ?? "Incompatible vantaApi range."
      );
    }
    resolveConfinedEntry(resolved, manifest.entry);
    assertRuntimeAllowed(manifest, bundled);
    const integrity = requireIntegrity
      ? assertPluginIntegrity(resolved, manifest)
      : {
          ok: true,
          expected: manifest.integrity.sha256.toLowerCase(),
          actual: manifest.integrity.sha256.toLowerCase(),
          entryPath: path.join(resolved, manifest.entry),
        };
    return {
      ok: true,
      pluginDir: resolved,
      manifest,
      integrity,
      bundled,
    };
  } catch (err: unknown) {
    if (isPluginError(err)) {
      code = err.code;
      errors.push(err.message);
    } else if (err instanceof Error) {
      errors.push(err.message);
    } else {
      errors.push(String(err));
    }
    return { ok: false, pluginDir: resolved, code, errors };
  }
}

export function assertValidPluginDir(
  pluginDir: string,
  options: ValidatePluginDirOptions = {}
): PluginValidationSuccess {
  const result = validatePluginDir(pluginDir, options);
  if (!result.ok) {
    const code = (PLUGIN_ERROR_CODES as readonly string[]).includes(result.code)
      ? (result.code as PluginErrorCode)
      : "PLUGIN_INVALID_MANIFEST";
    throw new PluginError(code, result.errors.join(" "));
  }
  return result;
}

export { PLUGIN_MANIFEST_FILENAME };
