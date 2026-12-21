import fs from "node:fs";
import path from "node:path";
import type { AuditLog, VantaSecuritySettings } from "@vanta-prime/policy";
import { PluginError } from "./errors.js";
import { assertPluginIntegrity, verifyPluginIntegrity } from "./integrity.js";
import {
  EMPTY_PERMISSIONS,
  type PluginManifest,
  type PluginPermissions,
} from "./manifest.js";
import {
  intersectPluginPermissions,
  normalizePermissions,
  type PermissionReview,
} from "./permissions.js";
import {
  PluginRegistry,
  emptyGrantedPermissions,
  type PluginRecord,
  type PluginState,
} from "./registry.js";
import { assertRuntimeAllowed, assertValidPluginDir, validatePluginDir } from "./validate.js";

export interface PluginManagerOptions {
  stateDir: string;
  audit: Pick<AuditLog, "append">;
  getSettings: () => VantaSecuritySettings;
  sessionId?: string;
}

export interface PluginInstallOptions {
  bundled?: boolean;
  actor?: string;
}

export interface PluginEnableOptions {
  approvedPermissions?: Partial<PluginPermissions>;
  actor?: string;
}

export interface PluginDisableOptions {
  reason?: string;
  actor?: string;
}

export interface PluginRemoveOptions {
  actor?: string;
}

export interface PluginInspectResult {
  id: string;
  state: PluginState;
  bundled: boolean;
  manifest: PluginManifest;
  requestedPermissions: PluginPermissions;
  grantedPermissions: PluginPermissions;
  integrity: PluginRecord["integrity"];
  installPath: string;
  installedAt: string;
  updatedAt: string;
  enabledAt?: string;
  disabledAt?: string;
  lastError?: string;
}

function copyPluginDir(sourceDir: string, destDir: string): void {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  copyDirConfined(path.resolve(sourceDir), destDir, path.resolve(sourceDir));
}

function copyDirConfined(sourceDir: string, destDir: string, root: string): void {
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(sourceDir, entry.name);
    const to = path.join(destDir, entry.name);
    const realFrom = entry.isSymbolicLink() ? fs.realpathSync(from) : from;
    const relative = path.relative(root, realFrom);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new PluginError(
        "PLUGIN_ENTRY_INVALID",
        `Plugin source contains a path that escapes the plugin directory: ${entry.name}`
      );
    }
    if (entry.isSymbolicLink()) {
      throw new PluginError(
        "PLUGIN_ENTRY_INVALID",
        `Plugin source must not contain symbolic links (${entry.name}).`
      );
    }
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      copyDirConfined(from, to, root);
      continue;
    }
    if (!entry.isFile()) {
      throw new PluginError(
        "PLUGIN_ENTRY_INVALID",
        `Plugin source contains an unsupported file type: ${entry.name}`
      );
    }
    fs.copyFileSync(from, to);
    try {
      fs.chmodSync(to, 0o600);
    } catch {
      // best-effort
    }
  }
}

function inspectRecord(record: PluginRecord): PluginInspectResult {
  return {
    id: record.id,
    state: record.state,
    bundled: record.bundled,
    manifest: record.manifest,
    requestedPermissions: record.requestedPermissions,
    grantedPermissions: record.grantedPermissions,
    integrity: record.integrity,
    installPath: record.installPath,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    enabledAt: record.enabledAt,
    disabledAt: record.disabledAt,
    lastError: record.lastError,
  };
}

export class PluginManager {
  readonly registry: PluginRegistry;
  private readonly audit: Pick<AuditLog, "append">;
  private readonly getSettings: () => VantaSecuritySettings;
  private readonly sessionId: string;

  constructor(options: PluginManagerOptions) {
    this.registry = new PluginRegistry(options.stateDir);
    this.audit = options.audit;
    this.getSettings = options.getSettings;
    this.sessionId = options.sessionId ?? "plugins";
    this.registry.ensureLayout();
  }

  list(): PluginInspectResult[] {
    return this.registry.list().map((record) => this.refreshIntegrity(record));
  }

  get(id: string): PluginInspectResult {
    return this.refreshIntegrity(this.registry.require(id));
  }

  validate(pluginDir: string, options: { bundled?: boolean } = {}) {
    return validatePluginDir(pluginDir, options);
  }

  reviewEnable(
    id: string,
    approvedPermissions?: Partial<PluginPermissions>
  ): PermissionReview {
    const record = this.registry.require(id);
    return intersectPluginPermissions(
      record.requestedPermissions,
      approvedPermissions ?? EMPTY_PERMISSIONS,
      this.getSettings()
    );
  }

  install(sourceDir: string, options: PluginInstallOptions = {}): PluginInspectResult {
    const bundled = options.bundled === true;
    const actor = options.actor ?? "operator";
    const validated = assertValidPluginDir(sourceDir, { bundled });
    const id = validated.manifest.id;
    if (this.registry.get(id)) {
      throw new PluginError(
        "PLUGIN_ALREADY_INSTALLED",
        `Plugin '${id}' is already installed.`
      );
    }

    const installPath = this.registry.installPathFor(id);
    copyPluginDir(validated.pluginDir, installPath);
    const installed = assertValidPluginDir(installPath, { bundled });
    const now = new Date().toISOString();
    const record: PluginRecord = {
      id,
      state: "disabled",
      bundled,
      installPath,
      manifest: installed.manifest,
      requestedPermissions: normalizePermissions(installed.manifest.permissions),
      grantedPermissions: emptyGrantedPermissions(),
      integrity: {
        ok: true,
        expected: installed.integrity.expected,
        actual: installed.integrity.actual,
        checkedAt: now,
      },
      installedAt: now,
      updatedAt: now,
      disabledAt: now,
    };
    this.registry.upsert(record);
    this.appendAudit({
      actor,
      toolName: "plugins.install",
      outcome: "allow",
      code: "PLUGIN_INSTALLED",
      reason: JSON.stringify({
        id,
        version: installed.manifest.version,
        bundled,
        state: "disabled",
        requestedPermissions: record.requestedPermissions,
      }),
    });
    return inspectRecord(record);
  }

  enable(id: string, options: PluginEnableOptions = {}): PluginInspectResult {
    const actor = options.actor ?? "operator";
    const record = this.registry.require(id);
    if (record.state === "active") {
      throw new PluginError(
        "PLUGIN_ALREADY_ACTIVE",
        `Plugin '${id}' is already active.`
      );
    }

    try {
      const validated = assertValidPluginDir(record.installPath, {
        bundled: record.bundled,
      });
      assertRuntimeAllowed(validated.manifest, record.bundled);
      const review = intersectPluginPermissions(
        validated.manifest.permissions,
        options.approvedPermissions ?? EMPTY_PERMISSIONS,
        this.getSettings()
      );
      const now = new Date().toISOString();
      const next: PluginRecord = {
        ...record,
        state: "active",
        manifest: validated.manifest,
        requestedPermissions: normalizePermissions(validated.manifest.permissions),
        grantedPermissions: review.granted,
        integrity: {
          ok: true,
          expected: validated.integrity.expected,
          actual: validated.integrity.actual,
          checkedAt: now,
        },
        updatedAt: now,
        enabledAt: now,
        lastError: undefined,
      };
      this.registry.upsert(next);
      this.appendAudit({
        actor,
        toolName: "plugins.enable",
        outcome: "allow",
        code: "PLUGIN_ENABLED",
        reason: JSON.stringify({
          id,
          requestedPermissions: review.requested,
          approvedPermissions: review.approved,
          grantedPermissions: review.granted,
        }),
      });
      return inspectRecord(next);
    } catch (err: unknown) {
      this.failClosed(record, actor, err);
      throw err;
    }
  }

  disable(id: string, options: PluginDisableOptions = {}): PluginInspectResult {
    const actor = options.actor ?? "operator";
    const record = this.registry.require(id);
    if (record.state !== "active") {
      throw new PluginError(
        "PLUGIN_NOT_ACTIVE",
        `Plugin '${id}' is not active.`
      );
    }
    const now = new Date().toISOString();
    const next: PluginRecord = {
      ...record,
      state: "disabled",
      grantedPermissions: emptyGrantedPermissions(),
      updatedAt: now,
      disabledAt: now,
    };
    this.registry.upsert(next);
    this.appendAudit({
      actor,
      toolName: "plugins.disable",
      outcome: "allow",
      code: "PLUGIN_DISABLED",
      reason: JSON.stringify({
        id,
        reason: options.reason ?? "operator_disabled",
      }),
    });
    return inspectRecord(next);
  }

  remove(id: string, options: PluginRemoveOptions = {}): { id: string; removed: true } {
    const actor = options.actor ?? "operator";
    const record = this.registry.require(id);
    if (record.state === "active") {
      this.disable(id, { actor, reason: "removed" });
    }
    this.registry.remove(id);
    fs.rmSync(record.installPath, { recursive: true, force: true });
    this.appendAudit({
      actor,
      toolName: "plugins.remove",
      outcome: "allow",
      code: "PLUGIN_REMOVED",
      reason: JSON.stringify({ id }),
    });
    return { id, removed: true };
  }

  private refreshIntegrity(record: PluginRecord): PluginInspectResult {
    const checkedAt = new Date().toISOString();
    try {
      const result = verifyPluginIntegrity(record.installPath, record.manifest);
      const integrity = {
        ok: result.ok,
        expected: result.expected,
        actual: result.actual,
        checkedAt,
      };
      if (!result.ok && record.state === "active") {
        const next: PluginRecord = {
          ...record,
          state: "error",
          grantedPermissions: emptyGrantedPermissions(),
          integrity,
          updatedAt: checkedAt,
          lastError: "PLUGIN_INTEGRITY_MISMATCH",
        };
        this.registry.upsert(next);
        return inspectRecord(next);
      }
      return inspectRecord({ ...record, integrity });
    } catch (err: unknown) {
      return inspectRecord({
        ...record,
        integrity: {
          ok: false,
          expected: record.integrity.expected,
          checkedAt,
        },
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private failClosed(record: PluginRecord, actor: string, err: unknown): void {
    const code =
      err instanceof PluginError ? err.code : "PLUGIN_INVALID_STATE";
    if (code !== "PLUGIN_INTEGRITY_MISMATCH" && code !== "PLUGIN_API_INCOMPATIBLE") {
      return;
    }
    const now = new Date().toISOString();
    this.registry.upsert({
      ...record,
      state: "error",
      grantedPermissions: emptyGrantedPermissions(),
      updatedAt: now,
      lastError: code,
      integrity: {
        ...record.integrity,
        ok: code !== "PLUGIN_INTEGRITY_MISMATCH" ? record.integrity.ok : false,
        checkedAt: now,
      },
    });
    this.appendAudit({
      actor,
      toolName: "plugins.enable",
      outcome: "block",
      code,
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  private appendAudit(input: {
    actor: string;
    toolName: string;
    outcome: "allow" | "block";
    code: string;
    reason: string;
  }): void {
    this.audit.append({
      sessionId: this.sessionId,
      agentId: input.actor,
      toolName: input.toolName,
      hookId: "plugins",
      outcome: input.outcome,
      code: input.code,
      reason: input.reason,
    });
  }
}
