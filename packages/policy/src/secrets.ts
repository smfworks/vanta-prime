import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SECRET_REF_REQUIRED = "SECRET_REF_REQUIRED";
export const SECRET_FILE_PERMISSIONS = "SECRET_FILE_PERMISSIONS";
export const SECRET_ENV_MISSING = "SECRET_ENV_MISSING";
export const SECRET_FILE_MISSING = "SECRET_FILE_MISSING";
export const SECRET_REF_INVALID = "SECRET_REF_INVALID";

const ENV_VAR_NAME = /^[A-Z][A-Z0-9_]*$/;
const RAW_SECRET_PREFIX =
  /^(?:sk-|xai-|Bearer\s+|ghp_|gho_|ghu_|ghs_|ghr_|xox[baprs]-)/i;

export class SettingsValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SettingsValidationError";
    this.code = code;
  }
}

export type SecretRefScheme = "none" | "env" | "file";

export type ParsedSecretRef =
  | { scheme: "none" }
  | { scheme: "env"; name: string }
  | { scheme: "file"; filePath: string };

export type ResolveSecretRefResult =
  | { ok: true; value: string | undefined }
  | { ok: false; code: string; reason: string };

export interface ResolveSecretRefOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export type SecretStatus = "none" | "resolved" | "missing" | "invalid_perms";

export interface SecretRefDescription {
  scheme: SecretRefScheme | "invalid";
  display: string;
}

function expandHomePath(input: string, homeDir: string): string {
  if (input === "~") return homeDir;
  if (input.startsWith("~/")) return path.join(homeDir, input.slice(2));
  return input;
}

export function looksLikeRawSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (RAW_SECRET_PREFIX.test(trimmed)) return true;
  if (trimmed.startsWith("env:") || trimmed.startsWith("file:") || trimmed === "none") {
    return false;
  }
  return true;
}

export function parseSecretRef(ref: string | undefined | null): ParsedSecretRef {
  if (ref === undefined || ref === null) return { scheme: "none" };
  const trimmed = ref.trim();
  if (trimmed === "" || trimmed === "none") return { scheme: "none" };

  if (looksLikeRawSecret(trimmed) && !trimmed.startsWith("env:") && !trimmed.startsWith("file:")) {
    throw new SettingsValidationError(
      SECRET_REF_REQUIRED,
      `${SECRET_REF_REQUIRED}: apiKeyRef must be a secret reference (env:NAME, file:PATH, or none), never a raw secret.`
    );
  }

  if (trimmed.startsWith("env:")) {
    const name = trimmed.slice("env:".length);
    if (!ENV_VAR_NAME.test(name)) {
      throw new SettingsValidationError(
        SECRET_REF_INVALID,
        `${SECRET_REF_INVALID}: env secret references must match env:<ENV_VAR_NAME> with ^[A-Z][A-Z0-9_]*$.`
      );
    }
    return { scheme: "env", name };
  }

  if (trimmed.startsWith("file:")) {
    const filePath = trimmed.slice("file:".length).trim();
    if (!filePath) {
      throw new SettingsValidationError(
        SECRET_REF_INVALID,
        `${SECRET_REF_INVALID}: file secret references must include a path.`
      );
    }
    return { scheme: "file", filePath };
  }

  throw new SettingsValidationError(
    SECRET_REF_REQUIRED,
    `${SECRET_REF_REQUIRED}: apiKeyRef must be a secret reference (env:NAME, file:PATH, or none), never a raw secret.`
  );
}

export function assertApiKeyRef(ref: string | undefined | null): void {
  parseSecretRef(ref);
}

export function describeSecretRef(ref: string | undefined | null): SecretRefDescription {
  try {
    const parsed = parseSecretRef(ref);
    switch (parsed.scheme) {
      case "none":
        return { scheme: "none", display: "none" };
      case "env":
        return { scheme: "env", display: `env:${parsed.name}` };
      case "file":
        return { scheme: "file", display: `file:${parsed.filePath}` };
      default: {
        const exhaustive: never = parsed;
        return exhaustive;
      }
    }
  } catch {
    return { scheme: "invalid", display: "invalid" };
  }
}

function resolveFilePath(filePath: string, homeDir: string): string {
  const expanded = expandHomePath(filePath, homeDir);
  return path.isAbsolute(expanded) ? expanded : path.resolve(homeDir, expanded);
}

function posixGroupOrWorldReadable(mode: number): boolean {
  return (mode & 0o077) !== 0;
}

export function resolveSecretRef(
  ref: string | undefined | null,
  options: ResolveSecretRefOptions = {}
): ResolveSecretRefResult {
  let parsed: ParsedSecretRef;
  try {
    parsed = parseSecretRef(ref);
  } catch (err: unknown) {
    if (err instanceof SettingsValidationError) {
      return { ok: false, code: err.code, reason: err.message };
    }
    return {
      ok: false,
      code: SECRET_REF_INVALID,
      reason: err instanceof Error ? err.message : "Invalid secret reference.",
    };
  }

  switch (parsed.scheme) {
    case "none":
      return { ok: true, value: undefined };
    case "env": {
      const env = options.env ?? process.env;
      const value = env[parsed.name];
      if (typeof value !== "string" || value.length === 0) {
        return {
          ok: false,
          code: SECRET_ENV_MISSING,
          reason: `${SECRET_ENV_MISSING}: environment variable ${parsed.name} is not set.`,
        };
      }
      return { ok: true, value };
    }
    case "file": {
      const homeDir = options.homeDir ?? os.homedir();
      const resolved = resolveFilePath(parsed.filePath, homeDir);
      let stats: fs.Stats;
      try {
        stats = fs.statSync(resolved);
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          return {
            ok: false,
            code: SECRET_FILE_MISSING,
            reason: `${SECRET_FILE_MISSING}: secret file was not found.`,
          };
        }
        return {
          ok: false,
          code: SECRET_FILE_MISSING,
          reason: `${SECRET_FILE_MISSING}: secret file could not be read.`,
        };
      }
      if (!stats.isFile()) {
        return {
          ok: false,
          code: SECRET_FILE_MISSING,
          reason: `${SECRET_FILE_MISSING}: secret path is not a regular file.`,
        };
      }
      if (process.platform !== "win32" && posixGroupOrWorldReadable(stats.mode)) {
        return {
          ok: false,
          code: SECRET_FILE_PERMISSIONS,
          reason: `${SECRET_FILE_PERMISSIONS}: secret file must not be group- or world-readable.`,
        };
      }
      try {
        const value = fs.readFileSync(resolved, "utf8").trim();
        if (!value) {
          return {
            ok: false,
            code: SECRET_FILE_MISSING,
            reason: `${SECRET_FILE_MISSING}: secret file is empty.`,
          };
        }
        return { ok: true, value };
      } catch {
        return {
          ok: false,
          code: SECRET_FILE_MISSING,
          reason: `${SECRET_FILE_MISSING}: secret file could not be read.`,
        };
      }
    }
    default: {
      const exhaustive: never = parsed;
      return exhaustive;
    }
  }
}

export function secretStatusForRef(
  ref: string | undefined | null,
  options: ResolveSecretRefOptions = {}
): SecretStatus {
  let parsed: ParsedSecretRef;
  try {
    parsed = parseSecretRef(ref);
  } catch {
    return "missing";
  }
  if (parsed.scheme === "none") return "none";
  const resolved = resolveSecretRef(ref, options);
  if (resolved.ok) return "resolved";
  if (resolved.code === SECRET_FILE_PERMISSIONS) return "invalid_perms";
  return "missing";
}
