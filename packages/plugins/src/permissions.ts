import {
  CAPABILITY_KEYS,
  hostMatchesAllowlist,
  type CapabilityKey,
  type VantaSecuritySettings,
} from "@vanta-prime/policy";
import { PluginError } from "./errors.js";
import {
  EMPTY_PERMISSIONS,
  FILESYSTEM_PERMISSIONS,
  type FilesystemPermission,
  type PluginPermissions,
} from "./manifest.js";

export type PluginPermissionCheck =
  | { kind: "capability"; capability: string }
  | { kind: "network"; host: string }
  | { kind: "secret"; name: string }
  | { kind: "filesystem"; access: "read" | "write" };

export interface PluginPermissionState {
  id: string;
  requested: PluginPermissions;
  granted: PluginPermissions;
}

export interface PermissionReview {
  requested: PluginPermissions;
  approved: PluginPermissions;
  granted: PluginPermissions;
  denied: PluginPermissions;
}

const FILESYSTEM_RANK: Record<FilesystemPermission, number> = {
  none: 0,
  "workspace-ro": 1,
  "workspace-rw": 2,
};

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

function minFilesystem(
  left: FilesystemPermission,
  right: FilesystemPermission
): FilesystemPermission {
  return FILESYSTEM_RANK[left] <= FILESYSTEM_RANK[right] ? left : right;
}

export function policyFilesystemAllowance(
  settings: VantaSecuritySettings
): FilesystemPermission {
  if (settings.capabilities["filesystem.writeWorkspace"]?.enabled) {
    return "workspace-rw";
  }
  if (settings.capabilities["filesystem.readWorkspace"]?.enabled) {
    return "workspace-ro";
  }
  return "none";
}

export function policyCapabilityAllowances(
  settings: VantaSecuritySettings
): CapabilityKey[] {
  return CAPABILITY_KEYS.filter((key) => settings.capabilities[key]?.enabled);
}

function hostDeclared(host: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  return hostMatchesAllowlist(host, patterns);
}

function intersectHosts(
  requested: readonly string[],
  approved: readonly string[],
  settings: VantaSecuritySettings
): string[] {
  const approvedSet = new Set(uniqueSorted(approved));
  const allowlist = settings.network.allowlist;
  return uniqueSorted(requested).filter((host) => {
    if (!approvedSet.has(host)) return false;
    if (allowlist.length === 0) return true;
    return hostMatchesAllowlist(host, allowlist) || allowlist.includes(host);
  });
}

export function normalizePermissions(
  input?: Partial<PluginPermissions> | null
): PluginPermissions {
  if (!input) return { ...EMPTY_PERMISSIONS, capabilities: [], network: [], secrets: [] };
  const filesystem = FILESYSTEM_PERMISSIONS.includes(
    input.filesystem as FilesystemPermission
  )
    ? (input.filesystem as FilesystemPermission)
    : "none";
  return {
    capabilities: uniqueSorted(input.capabilities ?? []).filter((key): key is CapabilityKey =>
      (CAPABILITY_KEYS as readonly string[]).includes(key)
    ),
    network: uniqueSorted(input.network ?? []),
    secrets: uniqueSorted(input.secrets ?? []),
    filesystem,
  };
}

/**
 * Effective grant is the intersection of the manifest request, the operator
 * approval, and current policy/settings allowances. Requests never auto-grant.
 */
export function intersectPluginPermissions(
  requestedInput: PluginPermissions,
  approvedInput: Partial<PluginPermissions> | null | undefined,
  settings: VantaSecuritySettings
): PermissionReview {
  const requested = normalizePermissions(requestedInput);
  const approved = normalizePermissions(approvedInput ?? EMPTY_PERMISSIONS);
  const allowedCapabilities = new Set(policyCapabilityAllowances(settings));
  const approvedCapabilities = new Set(approved.capabilities);
  const grantedCapabilities = requested.capabilities.filter(
    (key) => approvedCapabilities.has(key) && allowedCapabilities.has(key)
  );
  const approvedSecrets = new Set(approved.secrets);
  const grantedSecrets = requested.secrets.filter((name) => approvedSecrets.has(name));
  const grantedNetwork = intersectHosts(requested.network, approved.network, settings);
  const grantedFilesystem = minFilesystem(
    minFilesystem(requested.filesystem, approved.filesystem),
    policyFilesystemAllowance(settings)
  );

  const granted: PluginPermissions = {
    capabilities: grantedCapabilities,
    network: grantedNetwork,
    secrets: grantedSecrets,
    filesystem: grantedFilesystem,
  };

  const denied: PluginPermissions = {
    capabilities: requested.capabilities.filter(
      (key) => !granted.capabilities.includes(key)
    ),
    network: requested.network.filter((host) => !granted.network.includes(host)),
    secrets: requested.secrets.filter((name) => !granted.secrets.includes(name)),
    filesystem:
      FILESYSTEM_RANK[granted.filesystem] < FILESYSTEM_RANK[requested.filesystem]
        ? requested.filesystem
        : "none",
  };

  return { requested, approved, granted, denied };
}

function declaredCapability(
  requested: PluginPermissions,
  capability: string
): boolean {
  return requested.capabilities.includes(capability as CapabilityKey);
}

function grantedCapability(
  granted: PluginPermissions,
  capability: string
): boolean {
  return granted.capabilities.includes(capability as CapabilityKey);
}

function filesystemAllows(
  level: FilesystemPermission,
  access: "read" | "write"
): boolean {
  if (access === "read") return FILESYSTEM_RANK[level] >= FILESYSTEM_RANK["workspace-ro"];
  return level === "workspace-rw";
}

/**
 * Enforces plugin permission use. Throws PLUGIN_PERMISSION_UNDECLARED when the
 * plugin never requested the permission, and PLUGIN_PERMISSION_DENIED when the
 * request exists but the effective grant does not include it.
 */
export function assertPluginPermission(
  pluginState: PluginPermissionState,
  check: PluginPermissionCheck
): void {
  const requested = normalizePermissions(pluginState.requested);
  const granted = normalizePermissions(pluginState.granted);

  switch (check.kind) {
    case "capability": {
      if (!declaredCapability(requested, check.capability)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_UNDECLARED",
          `Plugin '${pluginState.id}' did not declare capability '${check.capability}'.`
        );
      }
      if (!grantedCapability(granted, check.capability)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_DENIED",
          `Plugin '${pluginState.id}' was not granted capability '${check.capability}'.`
        );
      }
      return;
    }
    case "network": {
      if (!hostDeclared(check.host, requested.network)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_UNDECLARED",
          `Plugin '${pluginState.id}' did not declare network host '${check.host}'.`
        );
      }
      if (!hostDeclared(check.host, granted.network)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_DENIED",
          `Plugin '${pluginState.id}' was not granted network host '${check.host}'.`
        );
      }
      return;
    }
    case "secret": {
      if (!requested.secrets.includes(check.name)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_UNDECLARED",
          `Plugin '${pluginState.id}' did not declare secret '${check.name}'.`
        );
      }
      if (!granted.secrets.includes(check.name)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_DENIED",
          `Plugin '${pluginState.id}' was not granted secret '${check.name}'.`
        );
      }
      return;
    }
    case "filesystem": {
      if (!filesystemAllows(requested.filesystem, check.access)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_UNDECLARED",
          `Plugin '${pluginState.id}' did not declare filesystem ${check.access} access.`
        );
      }
      if (!filesystemAllows(granted.filesystem, check.access)) {
        throw new PluginError(
          "PLUGIN_PERMISSION_DENIED",
          `Plugin '${pluginState.id}' was not granted filesystem ${check.access} access.`
        );
      }
      return;
    }
    default: {
      const exhaustive: never = check;
      throw new PluginError(
        "PLUGIN_PERMISSION_DENIED",
        `Unsupported permission check '${String(exhaustive)}'.`
      );
    }
  }
}
