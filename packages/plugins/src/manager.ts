import fs from "node:fs";
import path from "node:path";
import type { AuditLog, VantaSecuritySettings } from "@vanta-prime/policy";
import { PluginError, pluginErrorMessage } from "./errors.js";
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
import type { PluginHealth, PluginHostOptions } from "./hostTypes.js";
import {
  PluginHostSupervisor,
  type PluginHealthReport,
} from "./supervisor.js";
import { scrubHostError } from "./stderrBuffer.js";
import { PluginExtensionRegistry } from "./extensions.js";
import type { PluginToolDescriptor } from "./extensionTypes.js";

export interface PluginManagerOptions {
  stateDir: string;
  audit: Pick<AuditLog, "append">;
  getSettings: () => VantaSecuritySettings;
  sessionId?: string;
  host?: PluginHostOptions;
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
  readonly hosts: PluginHostSupervisor;
  readonly extensions: PluginExtensionRegistry;
  private readonly audit: Pick<AuditLog, "append">;
  private readonly getSettings: () => VantaSecuritySettings;
  private readonly sessionId: string;
  private readonly extraRedactionSecrets: readonly string[];

  constructor(options: PluginManagerOptions) {
    this.registry = new PluginRegistry(options.stateDir);
    this.audit = options.audit;
    this.getSettings = options.getSettings;
    this.sessionId = options.sessionId ?? "plugins";
    this.extraRedactionSecrets = options.host?.extraRedactionSecrets ?? [];
    this.registry.ensureLayout();
    this.extensions = new PluginExtensionRegistry(this.audit, this.sessionId);
    this.hosts = new PluginHostSupervisor({
      stateDir: options.stateDir,
      ...options.host,
      onHostFailed: async (pluginId, reason) => {
        await this.autoDisable(pluginId, reason, "host_failed");
      },
    });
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

  async enable(id: string, options: PluginEnableOptions = {}): Promise<PluginInspectResult> {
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
      try {
        await this.hosts.start(next);
        await this.extensions.activate(next, (pluginId, method, params) =>
          this.hosts.call(pluginId, method, params)
        );
      } catch (err: unknown) {
        const reason = this.scrub(pluginErrorMessage(err));
        this.extensions.deactivate(id, actor);
        await this.autoDisable(id, reason, "activate_failed", actor);
        throw err instanceof PluginError
          ? err
          : new PluginError("PLUGIN_HOST_FAILED", reason);
      }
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
      return inspectRecord(this.registry.require(id));
    } catch (err: unknown) {
      this.failClosed(record, actor, err);
      throw err;
    }
  }

  async disable(id: string, options: PluginDisableOptions = {}): Promise<PluginInspectResult> {
    const actor = options.actor ?? "operator";
    const record = this.registry.require(id);
    if (record.state !== "active") {
      throw new PluginError(
        "PLUGIN_NOT_ACTIVE",
        `Plugin '${id}' is not active.`
      );
    }
    this.extensions.deactivate(id, actor);
    await this.hosts.stop(id);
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

  async remove(id: string, options: PluginRemoveOptions = {}): Promise<{ id: string; removed: true }> {
    const actor = options.actor ?? "operator";
    const record = this.registry.require(id);
    if (record.state === "active") {
      await this.disable(id, { actor, reason: "removed" });
    } else {
      await this.hosts.stop(id);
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

  async checkHealth(id?: string): Promise<PluginHealthReport[]> {
    const records = id
      ? [this.registry.require(id)]
      : this.registry.list().filter((record) => record.state === "active");
    const reports: PluginHealthReport[] = [];
    for (const record of records) {
      reports.push(await this.checkOneHealth(record));
    }
    return reports;
  }

  async startActiveHosts(): Promise<void> {
    for (const record of this.registry.list()) {
      if (record.state !== "active") continue;
      if (this.hosts.isRunning(record.id)) continue;
      try {
        await this.hosts.start(record);
        await this.extensions.activate(record, (pluginId, method, params) =>
          this.hosts.call(pluginId, method, params)
        );
      } catch (err: unknown) {
        this.extensions.deactivate(record.id);
        await this.autoDisable(record.id, this.scrub(pluginErrorMessage(err)), "activate_failed");
      }
    }
  }

  async shutdownAll(): Promise<void> {
    await this.hosts.shutdownAll();
  }

  async call(id: string, method: string, params?: unknown): Promise<unknown> {
    const record = this.registry.require(id);
    if (record.state !== "active") {
      throw new PluginError("PLUGIN_NOT_ACTIVE", `Plugin '${id}' is not active.`);
    }
    return this.hosts.call(id, method, params);
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    const tool = this.extensions.tools.get(toolName);
    if (!tool) {
      throw new PluginError(
        "PLUGIN_TOOL_UNDECLARED",
        `Plugin tool '${toolName}' is not registered.`
      );
    }
    const record = this.registry.require(tool.pluginId);
    if (record.state !== "active") {
      throw new PluginError(
        "PLUGIN_NOT_ACTIVE",
        `Plugin '${tool.pluginId}' is not active.`
      );
    }
    this.extensions.tools.assertExecutable(record, toolName, args);
    const result = await this.hosts.call(record.id, "tools.execute", {
      name: toolName,
      args,
    });
    if (typeof result === "string") return result;
    if (result && typeof result === "object" && "output" in result) {
      const output = (result as { output: unknown }).output;
      return typeof output === "string" ? output : JSON.stringify(output ?? null);
    }
    return JSON.stringify(result ?? null);
  }

  listAskOnlyTools(): PluginToolDescriptor[] {
    return this.extensions.tools.list().filter((tool) => tool.askOnly);
  }

  private async checkOneHealth(record: PluginRecord): Promise<PluginHealthReport> {
    if (record.state !== "active") {
      return {
        id: record.id,
        ok: false,
        running: false,
        error: `Plugin '${record.id}' is not active.`,
      };
    }
    try {
      if (!this.hosts.isRunning(record.id)) {
        await this.hosts.start(record);
      }
      const health = await this.hosts.health(record.id);
      if (!health.ok) {
        const reason = this.scrub(
          `Plugin health check returned ok=false${
            health.details ? `: ${JSON.stringify(health.details)}` : ""
          }`
        );
        await this.autoDisable(record.id, reason, "health_failed");
        return { id: record.id, ok: false, running: false, health, error: reason };
      }
      return { id: record.id, ok: true, running: true, health };
    } catch (err: unknown) {
      const reason = this.scrub(pluginErrorMessage(err));
      await this.autoDisable(record.id, reason, "health_failed");
      return { id: record.id, ok: false, running: false, error: reason };
    }
  }

  private async autoDisable(
    id: string,
    reason: string,
    cause: string,
    actor = "plugin-host"
  ): Promise<void> {
    const record = this.registry.get(id);
    if (!record) return;
    const scrubbed = this.scrub(reason);
    this.extensions.deactivate(id, actor);
    await this.hosts.stop(id);
    if (record.state !== "active" && record.lastError === scrubbed) {
      return;
    }
    const now = new Date().toISOString();
    this.registry.upsert({
      ...record,
      state: "disabled",
      grantedPermissions: emptyGrantedPermissions(),
      updatedAt: now,
      disabledAt: now,
      lastError: scrubbed,
    });
    this.appendAudit({
      actor,
      toolName: "plugins.host",
      outcome: "block",
      code: "PLUGIN_HOST_FAILED",
      reason: JSON.stringify({ id, cause, error: scrubbed }),
    });
    this.appendAudit({
      actor,
      toolName: "plugins.disable",
      outcome: "block",
      code: "PLUGIN_DISABLED",
      reason: JSON.stringify({ id, reason: cause, error: scrubbed }),
    });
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
        void this.hosts.stop(record.id);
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

  private scrub(text: string): string {
    return scrubHostError(text, this.extraRedactionSecrets);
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

export type { PluginHealth, PluginHealthReport };
