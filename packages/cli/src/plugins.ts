import path from "node:path";
import { AuditLog, SettingsStore } from "@vanta-prime/policy";
import {
  PluginManager,
  isPluginError,
  pluginErrorMessage,
  validatePluginDir,
  type PluginInspectResult,
  type PluginPermissions,
} from "@vanta-prime/plugins";
import type { CliFlags } from "./args.js";
import { isInitialized, type HomeLayout } from "./home.js";
import { fail, printJson, printLine } from "./output.js";

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(
    `Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`,
    json
  );
}

function withManager<T>(
  layout: HomeLayout,
  fn: (manager: PluginManager, audit: AuditLog) => T
): T {
  const store = new SettingsStore(layout.workspace, layout.settingsPath);
  const audit = new AuditLog(layout.auditDbPath);
  const manager = new PluginManager({
    stateDir: layout.pluginsDir,
    audit,
    getSettings: () => store.loadSync(),
    sessionId: "cli",
  });
  try {
    return fn(manager, audit);
  } finally {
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

export async function cmdPluginsList(
  layout: HomeLayout,
  flags: CliFlags
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  try {
    const plugins = withManager(layout, (manager) => manager.list());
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
    const plugin = withManager(layout, (manager) => manager.get(id));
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
    const plugin = withManager(layout, (manager) =>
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
    return withManager(layout, (manager) => {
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
      const plugin = manager.enable(id, {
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
    const plugin = withManager(layout, (manager) =>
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
    const result = withManager(layout, (manager) =>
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
