import fs from "node:fs";
import path from "node:path";
import { CAPABILITY_KEYS, type CapabilityKey } from "@vanta-prime/policy";
import { z } from "zod";
import { PluginError } from "./errors.js";
import { isValidSemVer } from "./semver.js";

export const PLUGIN_MANIFEST_FILENAME = "vanta-plugin.json";

export const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9._-]{1,127}$/;

export const PLUGIN_RUNTIMES = ["process", "in-process"] as const;
export type PluginRuntime = (typeof PLUGIN_RUNTIMES)[number];

export const FILESYSTEM_PERMISSIONS = [
  "none",
  "workspace-ro",
  "workspace-rw",
] as const;
export type FilesystemPermission = (typeof FILESYSTEM_PERMISSIONS)[number];

const CapabilityKeySchema = z.enum(
  CAPABILITY_KEYS as unknown as [CapabilityKey, ...CapabilityKey[]]
);

const ContributionDescriptorSchema = z.union([
  z.string().min(1),
  z
    .object({
      id: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      description: z.string().optional(),
    })
    .passthrough()
    .refine((value) => Boolean(value.id || value.name), {
      message: "Contribution descriptors must include id or name.",
    }),
]);

export const PluginContributesSchema = z
  .object({
    tools: z.array(ContributionDescriptorSchema).optional(),
    policyHooks: z.array(ContributionDescriptorSchema).optional(),
    providers: z.array(ContributionDescriptorSchema).optional(),
    channels: z.array(ContributionDescriptorSchema).optional(),
    triggers: z.array(ContributionDescriptorSchema).optional(),
    ui: z.array(ContributionDescriptorSchema).optional(),
  })
  .strict();

export type PluginContributes = z.infer<typeof PluginContributesSchema>;

export const PluginPermissionsSchema = z
  .object({
    capabilities: z.array(CapabilityKeySchema).default([]),
    network: z.array(z.string().min(1)).default([]),
    secrets: z
      .array(
        z
          .string()
          .min(1)
          .refine((value) => !value.includes("=") && !/\s/.test(value), {
            message: "Secret permissions must be key names only, never values.",
          })
      )
      .default([]),
    filesystem: z.enum(FILESYSTEM_PERMISSIONS).default("none"),
  })
  .strict();

export type PluginPermissions = z.infer<typeof PluginPermissionsSchema>;

export const PluginIntegritySchema = z
  .object({
    sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i, "integrity.sha256 must be a 64-character hex digest"),
  })
  .strict();

export type PluginIntegrity = z.infer<typeof PluginIntegritySchema>;

export const PluginManifestSchema = z
  .object({
    id: z
      .string()
      .regex(
        PLUGIN_ID_REGEX,
        "id must be a reverse-domain or dotted slug matching ^[a-z0-9][a-z0-9._-]{1,127}$"
      ),
    version: z
      .string()
      .refine(isValidSemVer, "version must be valid semver (X.Y.Z with optional prerelease/build)"),
    vantaApi: z.string().min(1),
    entry: z.string().min(1),
    runtime: z.enum(PLUGIN_RUNTIMES).default("process"),
    contributes: PluginContributesSchema.optional(),
    permissions: PluginPermissionsSchema.default({
      capabilities: [],
      network: [],
      secrets: [],
      filesystem: "none",
    }),
    integrity: PluginIntegritySchema,
  })
  .strict();

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const EMPTY_PERMISSIONS: PluginPermissions = {
  capabilities: [],
  network: [],
  secrets: [],
  filesystem: "none",
};

function formatZodError(err: z.ZodError): string {
  return err.issues
    .map((issue) => {
      const pathLabel = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${pathLabel}${issue.message}`;
    })
    .join("; ");
}

export function parsePluginManifest(input: unknown): PluginManifest {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input) as unknown;
    } catch {
      throw new PluginError(
        "PLUGIN_INVALID_MANIFEST",
        "vanta-plugin.json is not valid JSON."
      );
    }
  }
  const parsed = PluginManifestSchema.safeParse(value);
  if (!parsed.success) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      `Invalid vanta-plugin.json: ${formatZodError(parsed.error)}`
    );
  }
  assertEntryPathShape(parsed.data.entry);
  return parsed.data;
}

export function assertEntryPathShape(entry: string): void {
  const trimmed = entry.trim();
  if (!trimmed) {
    throw new PluginError("PLUGIN_ENTRY_INVALID", "Plugin entry path is required.");
  }
  if (path.isAbsolute(trimmed) || trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' must be a relative path inside the plugin directory.`
    );
  }
  const segments = trimmed.split(/[\\/]/);
  if (segments.some((segment) => segment === ".." || segment === "")) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' must not contain '..' or empty path segments.`
    );
  }
  if (trimmed.includes("\0")) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      "Plugin entry path contains an invalid NUL byte."
    );
  }
}

export function resolveConfinedEntry(pluginDir: string, entry: string): string {
  assertEntryPathShape(entry);
  const root = path.resolve(pluginDir);
  const resolved = path.resolve(root, entry);
  const relative = path.relative(root, resolved);
  if (
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    relative.split(path.sep).includes("..")
  ) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' escapes the plugin directory.`
    );
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin directory does not exist: ${pluginDir}`
    );
  }

  if (!fs.existsSync(resolved)) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' does not exist.`
    );
  }

  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink()) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' must not be a symbolic link.`
    );
  }
  if (!stat.isFile()) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' must be a regular file.`
    );
  }

  const realEntry = fs.realpathSync(resolved);
  const realRelative = path.relative(realRoot, realEntry);
  if (
    realRelative.startsWith("..") ||
    path.isAbsolute(realRelative) ||
    realRelative.split(path.sep).includes("..")
  ) {
    throw new PluginError(
      "PLUGIN_ENTRY_INVALID",
      `Plugin entry '${entry}' resolves outside the plugin directory.`
    );
  }
  return realEntry;
}

export function readPluginManifestFile(pluginDir: string): PluginManifest {
  const manifestPath = path.join(pluginDir, PLUGIN_MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    throw new PluginError(
      "PLUGIN_INVALID_MANIFEST",
      `Missing ${PLUGIN_MANIFEST_FILENAME} in ${pluginDir}.`
    );
  }
  const raw = fs.readFileSync(manifestPath, "utf8");
  return parsePluginManifest(raw);
}

export function isCapabilityKey(value: string): value is CapabilityKey {
  return (CAPABILITY_KEYS as readonly string[]).includes(value);
}
