import fs from "node:fs";
import path from "node:path";
import { PluginError } from "./errors.js";
import {
  EMPTY_PERMISSIONS,
  type PluginManifest,
  type PluginPermissions,
} from "./manifest.js";

export const PLUGIN_STATES = ["disabled", "active", "error"] as const;
export type PluginState = (typeof PLUGIN_STATES)[number];

export interface PluginIntegrityStatus {
  ok: boolean;
  expected: string;
  actual?: string;
  checkedAt: string;
}

export interface PluginRecord {
  id: string;
  state: PluginState;
  bundled: boolean;
  installPath: string;
  manifest: PluginManifest;
  requestedPermissions: PluginPermissions;
  grantedPermissions: PluginPermissions;
  integrity: PluginIntegrityStatus;
  installedAt: string;
  updatedAt: string;
  enabledAt?: string;
  disabledAt?: string;
  lastError?: string;
}

export interface PluginRegistryFile {
  version: 1;
  plugins: Record<string, PluginRecord>;
}

const REGISTRY_FILENAME = "registry.json";

function emptyRegistry(): PluginRegistryFile {
  return { version: 1, plugins: {} };
}

function atomicWriteJson(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  );
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(temp, payload, { mode: 0o600, flag: "wx" });
  try {
    fs.chmodSync(temp, 0o600);
  } catch {
    // best-effort on filesystems without POSIX permissions
  }
  fs.renameSync(temp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // best-effort
  }
}

export class PluginRegistry {
  readonly stateDir: string;
  readonly registryPath: string;
  readonly installRoot: string;

  constructor(stateDir: string) {
    this.stateDir = path.resolve(stateDir);
    this.registryPath = path.join(this.stateDir, REGISTRY_FILENAME);
    this.installRoot = path.join(this.stateDir, "installed");
  }

  ensureLayout(): void {
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.installRoot, { recursive: true, mode: 0o700 });
  }

  load(): PluginRegistryFile {
    this.ensureLayout();
    try {
      const raw = fs.readFileSync(this.registryPath, "utf8");
      const parsed = JSON.parse(raw) as PluginRegistryFile;
      if (!parsed || parsed.version !== 1 || typeof parsed.plugins !== "object") {
        throw new PluginError(
          "PLUGIN_INVALID_STATE",
          `Plugin registry at ${this.registryPath} is malformed.`
        );
      }
      return {
        version: 1,
        plugins: parsed.plugins ?? {},
      };
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return emptyRegistry();
      throw err;
    }
  }

  save(registry: PluginRegistryFile): void {
    this.ensureLayout();
    atomicWriteJson(this.registryPath, registry);
  }

  list(): PluginRecord[] {
    return Object.values(this.load().plugins).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
  }

  get(id: string): PluginRecord | undefined {
    return this.load().plugins[id];
  }

  require(id: string): PluginRecord {
    const record = this.get(id);
    if (!record) {
      throw new PluginError("PLUGIN_NOT_FOUND", `Plugin '${id}' is not installed.`);
    }
    return record;
  }

  upsert(record: PluginRecord): PluginRecord {
    const registry = this.load();
    registry.plugins[record.id] = record;
    this.save(registry);
    return record;
  }

  remove(id: string): PluginRecord {
    const registry = this.load();
    const existing = registry.plugins[id];
    if (!existing) {
      throw new PluginError("PLUGIN_NOT_FOUND", `Plugin '${id}' is not installed.`);
    }
    delete registry.plugins[id];
    this.save(registry);
    return existing;
  }

  installPathFor(id: string): string {
    return path.join(this.installRoot, id);
  }
}

export function emptyGrantedPermissions(): PluginPermissions {
  return {
    capabilities: [...EMPTY_PERMISSIONS.capabilities],
    network: [...EMPTY_PERMISSIONS.network],
    secrets: [...EMPTY_PERMISSIONS.secrets],
    filesystem: EMPTY_PERMISSIONS.filesystem,
  };
}
