import path from "node:path";
import { scaffoldPlugin } from "@vanta-prime/create-vanta-plugin";
import { AuditLog, SettingsStore } from "@vanta-prime/policy";
import {
  PluginManager,
  isPluginError,
  pluginErrorMessage,
  validatePluginDir,
  type PluginHealthReport,
  type PluginInspectResult,
  type PluginPermissions,
} from "@vanta-prime/plugins";
import type { CliFlags } from "./args.js";
import { DEFAULT_PORT, isInitialized, readToken, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";
import { isPidAlive, readPidFile } from "./proc.js";

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(
    `Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`,
    json
  );
}

async function withManager<T>(
  layout: HomeLayout,
  fn: (manager: PluginManager, audit: AuditLog) => Promise<T> | T
): Promise<T> {
  const store = new SettingsStore(layout.workspace, layout.settingsPath);
  const audit = new AuditLog(layout.auditDbPath);
  const manager = new PluginManager({
    stateDir: layout.pluginsDir,
    audit,
    getSettings: () => store.loadSync(),
    sessionId: "cli",
  });
  try {
    return await fn(manager, audit);
  } finally {
    await manager.shutdownAll();
    audit.close();
  }
}

function printPlugin(plugin: PluginInspectResult): void {
  printLine(`${plugin.id}  ${plugin.state}  bundled=${plugin.bundled}`);
  printLine(`  version: ${plugin.manifest.version}`);
  printLine(`  runtime: ${plugin.manifest.runtime}`);
  printLine(`  integrity: ${plugin.integrity.ok ? "ok" : "mismatch"}`);
  printLine(
    `  requested: capabilities=${plugin.requestedPermissions.capabilities.join(",") || "-"} network=${plugin.requestedPermissions.network.join(",") || "-"} secrets=${plugin.requestedPermissions.secrets.join(",") || "-"} filesystem=${plugin.requestedPermissions.filesystem}`
  );
  printLine(
    `  granted: capabilities=${plugin.grantedPermissions.capabilities.join(",") || "-"} network=${plugin.grantedPermissions.network.join(",") || "-"} secrets=${plugin.grantedPermissions.secrets.join(",") || "-"} filesystem=${plugin.grantedPermissions.filesystem}`
  );
  if (plugin.lastError) printLine(`  lastError: ${plugin.lastError}`);
}

function printPermissionReview(
  id: string,
  requested: PluginPermissions,
  granted: PluginPermissions
): void {
  printLine(`Permission review for ${id}:`);
  printLine(
    `  requested capabilities: ${requested.capabilities.join(", ") || "(none)"}`
  );
  printLine(`  requested network: ${requested.network.join(", ") || "(none)"}`);
  printLine(`  requested secrets: ${requested.secrets.join(", ") || "(none)"}`);
  printLine(`  requested filesystem: ${requested.filesystem}`);
  printLine(
    `  granted capabilities: ${granted.capabilities.join(", ") || "(none)"}`
  );
  printLine(`  granted network: ${granted.network.join(", ") || "(none)"}`);
  printLine(`  granted secrets: ${granted.secrets.join(", ") || "(none)"}`);
  printLine(`  granted filesystem: ${granted.filesystem}`);
}

function handlePluginFailure(err: unknown, json: boolean): number {
  const code = isPluginError(err) ? err.code : undefined;
  return fail(pluginErrorMessage(err), json, code ? { code } : undefined);
}

function gatewayPid(layout: HomeLayout): number | null {
  const pid = readPidFile(layout.pidPath);
  if (pid === null) return null;
  return isPidAlive(pid) ? pid : null;
}

async function gatewayPluginHealth(
  layout: HomeLayout,
  flags: CliFlags,
  id?: string
): Promise<{ ok: boolean; reports: PluginHealthReport[] }> {
  const token = readToken(layout.tokenPath);
  const port = flags.port ?? DEFAULT_PORT;
  const ws = new WebSocket(
    `ws://${flags.host}:${port}/?token=${encodeURIComponent(token)}`
  );
  try {
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () =>
        reject(new Error("Failed to connect to the local gateway."))
      );
    });
    const result = await new Promise<{ ok: boolean; reports: PluginHealthReport[] }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("Gateway plugins.health timed out."));
        }, 10_000);
        ws.addEventListener("message", (event) => {
          try {
            const msg = JSON.parse(String(event.data)) as {
              id?: number;
              result?: { ok: boolean; reports: PluginHealthReport[] };
              error?: { message?: string };
            };
            if (msg.id !== 1) return;
            clearTimeout(timer);
            if (msg.error) {
              reject(new Error(msg.error.message ?? "Gateway plugins.health failed."));
              return;
            }
            resolve(msg.result ?? { ok: false, reports: [] });
          } catch (err: unknown) {
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "plugins.health",
            params: id ? { id } : {},
          })
        );
      }
    );
    return result;
  } finally {
    ws.close();
  }
}

function printHealthReports(reports: PluginHealthReport[]): void {
  if (reports.length === 0) {
    printLine("No active plugins.");
    return;
  }
  for (const report of reports) {
    const status = report.ok ? "ok" : "unhealthy";
    printLine(`${report.id}  ${status}  running=${report.running}`);
    if (report.error) printLine(`  error: ${report.error}`);
  }
}

export async function cmdPluginsList(
  layout: HomeLayout,
  flags: CliFlags
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  try {
    const plugins = await withManager(layout, (manager) => manager.list());
    if (flags.json) {
      printJson({ ok: true, plugins });
      return 0;
    }
    if (plugins.length === 0) {
      printLine("No plugins installed.");
      return 0;
    }
    for (const plugin of plugins) printPlugin(plugin);
    return 0;
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}

export async function cmdPluginsInspect(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const id = rest[0]?.trim();
  if (!id) return fail("Usage: vanta plugins inspect <id>", flags.json);
  try {
    const plugin = await withManager(layout, (manager) => manager.get(id));
    if (flags.json) {
      printJson({ ok: true, plugin });
      return 0;
    }
    printPlugin(plugin);
    return 0;
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}

export async function cmdPluginsInit(
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const dir = rest[0]?.trim();
  if (!dir) {
    return fail(
      "Usage: vanta plugins init <dir> [--id <id>] [--name <name>] [--with-hook] [--with-ui]",
      flags.json
    );
  }
  try {
    const result = scaffoldPlugin({
      dir,
      id: flags.id,
      name: flags.name,
      withHook: flags.withHook,
      withUi: flags.withUi,
    });
    if (flags.json) {
      printJson({ ok: true, ...result });
      return 0;
    }
    printLine(`Created plugin ${result.id} in ${result.pluginDir}`);
    printLine("Next: vanta plugins validate " + result.pluginDir);
    return 0;
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}

export async function cmdPluginsValidate(
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const dir = rest[0]?.trim();
  if (!dir) return fail("Usage: vanta plugins validate <dir>", flags.json);
  const result = validatePluginDir(path.resolve(dir));
  if (flags.json) {
    printJson(result);
    return result.ok ? 0 : 1;
  }
  if (result.ok) {
    printLine(`PASS  ${result.manifest.id}  ${result.pluginDir}`);
    return 0;
  }
  printLine(`FAIL  ${result.pluginDir}`);
  printLine(`  code: ${result.code}`);
  for (const error of result.errors) printLine(`  - ${error}`);
  return 1;
}

export async function cmdPluginsInstall(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const dir = rest[0]?.trim();
  if (!dir) return fail("Usage: vanta plugins install <dir>", flags.json);
  try {
    const plugin = await withManager(layout, (manager) =>
      manager.install(path.resolve(dir), { actor: "operator" })
    );
    if (flags.json) {
      printJson({ ok: true, plugin });
      return 0;
    }
    printLine(`Installed ${plugin.id} in state ${plugin.state}.`);
    printPlugin(plugin);
    return 0;
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}

export async function cmdPluginsEnable(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const id = rest[0]?.trim();
  if (!id) return fail("Usage: vanta plugins enable <id> [--yes]", flags.json);
  try {
    return await withManager(layout, async (manager) => {
      const current = manager.get(id);
      const review = manager.reviewEnable(id, current.requestedPermissions);
      if (!flags.yes) {
        if (flags.json) {
          printJson({
            ok: false,
            code: "PLUGIN_PERMISSION_REVIEW_REQUIRED",
            error: "Re-run with --yes after reviewing requested permissions.",
            review,
          });
        } else {
          printPermissionReview(id, review.requested, review.granted);
          printLine("Re-run with --yes to enable this plugin.");
        }
        return 1;
      }
      const plugin = await manager.enable(id, {
        actor: "operator",
        approvedPermissions: current.requestedPermissions,
      });
      if (flags.json) {
        printJson({ ok: true, plugin, review });
        return 0;
      }
      printPermissionReview(id, review.requested, review.granted);
      printLine(`Enabled ${plugin.id}.`);
      return 0;
    });
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}

export async function cmdPluginsDisable(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const id = rest[0]?.trim();
  if (!id) return fail("Usage: vanta plugins disable <id>", flags.json);
  try {
    const plugin = await withManager(layout, (manager) =>
      manager.disable(id, { actor: "operator", reason: "operator_disabled" })
    );
    if (flags.json) {
      printJson({ ok: true, plugin });
      return 0;
    }
    printLine(`Disabled ${plugin.id}.`);
    return 0;
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}

export async function cmdPluginsRemove(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const id = rest[0]?.trim();
  if (!id) return fail("Usage: vanta plugins remove <id>", flags.json);
  try {
    const result = await withManager(layout, (manager) =>
      manager.remove(id, { actor: "operator" })
    );
    if (flags.json) {
      printJson({ ok: true, ...result });
      return 0;
    }
    printLine(`Removed ${result.id}.`);
    return 0;
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}

export async function cmdPluginsHealth(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const id = rest[0]?.trim() || undefined;
  try {
    const payload =
      gatewayPid(layout) !== null
        ? await gatewayPluginHealth(layout, flags, id)
        : await withManager(layout, async (manager) => {
            const reports = await manager.checkHealth(id);
            return { ok: reports.every((report) => report.ok), reports };
          });
    if (flags.json) {
      printJson(payload);
      return payload.ok ? 0 : 1;
    }
    printHealthReports(payload.reports);
    return payload.ok ? 0 : 1;
  } catch (err: unknown) {
    return handlePluginFailure(err, flags.json);
  }
}
