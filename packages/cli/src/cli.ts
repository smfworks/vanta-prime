import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AuditLog,
  SettingsStore,
  assertDeclaredOutboundHost,
  listProviders,
  listProviderRoles,
  loadDefaultSettings,
  resolveActiveProvider,
  testProviderConnection,
} from "@vanta-prime/policy";
import { SnapshotStore, restoreSnapshot } from "@vanta-prime/verify";
import {
  resolveLayeredSkillRoots,
  resolveValidateTarget,
  validateSkillDirectory,
  validateSkillsRoot,
  type SkillLayer,
} from "@vanta-prime/skills";
import { HELP_TEXT, parseArgs, type CliFlags } from "./args.js";
import {
  cmdPluginsDisable,
  cmdPluginsEnable,
  cmdPluginsHealth,
  cmdPluginsInspect,
  cmdPluginsInstall,
  cmdPluginsList,
  cmdPluginsRemove,
  cmdPluginsInit,
  cmdPluginsValidate,
} from "./plugins.js";
import { cmdConsole, type ConsoleDeps, type StartResult } from "./console.js";
import { fetchHealth, waitForHealth } from "./health.js";
import {
  DEFAULT_PORT,
  HOME_DIR_MODE,
  SECRET_FILE_MODE,
  ensureDir,
  isInitialized,
  layoutFor,
  readToken,
  resolveHomeDir,
  writeSecretFile,
  type HomeLayout,
} from "./home.js";
import { formatDoctorReport, runDoctorChecks } from "./doctor.js";
import { cmdPersistent } from "./persistent.js";
import { cmdWorkflow } from "./workflow.js";
import { cmdVcs } from "./vcs.js";
import { cmdSubagents } from "./subagents.js";
import { cmdEvidence } from "./evidence.js";
import { cmdArtifacts } from "./artifacts.js";
import { cmdChannels } from "./channels.js";
import { cmdScheduler } from "./scheduler.js";
import {
  cmdImproveCandidates,
  cmdImproveDemo,
  cmdImproveEvidence,
  cmdImproveLessons,
  cmdImproveProbes,
  cmdImprovePromotions,
} from "./improve.js";
import { verifyAuditDb, verifySourcesDb } from "./integrity.js";
import { fail, printError, printJson, printLine } from "./output.js";
import {
  isPidAlive,
  readEndpointFile,
  readPidFile,
  removePidFile,
  resolveBuiltOrSource,
  sleep,
  terminateProcess,
  waitForExit,
  writeEndpointFile,
  writePidFile,
} from "./proc.js";

function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function bindUrl(host: string, port: number): string {
  return `http://${host}:${port}`;
}

function gatewayEnv(
  layout: HomeLayout,
  flags: CliFlags,
  token: string
): NodeJS.ProcessEnv {
  const port = flags.port ?? DEFAULT_PORT;
  return {
    ...process.env,
    VANTA_HOME: layout.home,
    VANTA_WORKSPACE: layout.workspace,
    VANTA_HOST: flags.host,
    VANTA_PORT: String(port),
    VANTA_GATEWAY_TOKEN: token,
    VANTA_AUDIT_DB: layout.auditDbPath,
    VANTA_SOURCES_DB: layout.sourcesDbPath,
    VANTA_SETTINGS_PATH: layout.settingsPath,
    VANTA_MEMORY_DB: path.join(layout.dataDir, "vanta.db"),
  };
}

function requireInitialized(layout: HomeLayout, json: boolean): number | null {
  if (isInitialized(layout)) return null;
  return fail(
    `Vanta Prime is not initialized at ${layout.home}. Run 'vanta init' first.`,
    json
  );
}

function livePid(layout: HomeLayout): number | null {
  const pid = readPidFile(layout.pidPath);
  if (pid === null) return null;
  if (isPidAlive(pid)) return pid;
  removePidFile(layout.pidPath);
  return null;
}

/**
 * The address a command should talk to. Without --port, a gateway this home is
 * already running wins over the default, whatever port it was started on.
 */
function resolveEndpoint(
  layout: HomeLayout,
  flags: CliFlags
): { host: string; port: number; pid: number | null; recorded: { host: string; port: number } | null } {
  const pid = livePid(layout);
  const recorded = pid === null ? null : readEndpointFile(layout.endpointPath, pid);
  if (flags.port === undefined && recorded) {
    return { host: recorded.host, port: recorded.port, pid, recorded };
  }
  return { host: flags.host, port: flags.port ?? DEFAULT_PORT, pid, recorded };
}

async function cmdInit(layout: HomeLayout, flags: CliFlags): Promise<number> {
  ensureDir(layout.home, HOME_DIR_MODE);
  ensureDir(layout.workspace, HOME_DIR_MODE);
  ensureDir(layout.dataDir, HOME_DIR_MODE);
  ensureDir(layout.snapshotsDir, HOME_DIR_MODE);
  ensureDir(layout.pluginsDir, HOME_DIR_MODE);

  const tokenExists = fs.existsSync(layout.tokenPath);
  if (tokenExists && !flags.force) {
    return fail(
      `Gateway token already exists at ${layout.tokenPath}. Re-run with --force to replace it.`,
      flags.json,
      { tokenPath: layout.tokenPath }
    );
  }
  writeSecretFile(layout.tokenPath, `${generateToken()}\n`);

  if (!fs.existsSync(layout.settingsPath)) {
    const store = new SettingsStore(layout.workspace, layout.settingsPath);
    store.saveSync(loadDefaultSettings(layout.workspace));
  }

  const token = readToken(layout.tokenPath);
  const payload = {
    ok: true,
    home: layout.home,
    tokenPath: layout.tokenPath,
    settingsPath: layout.settingsPath,
    workspace: layout.workspace,
    createdToken: true,
    ...(flags.showToken ? { token } : {}),
    nextSteps: [
      "vanta console",
      "vanta doctor",
    ],
  };

  if (flags.json) {
    printJson(payload);
    return 0;
  }

  printLine(`Initialized Vanta Prime home at ${layout.home}`);
  if (flags.showToken) {
    printLine(`Gateway token: ${token}`);
  } else {
    printLine(`Gateway token stored at ${layout.tokenPath}`);
  }
  printLine("Next steps:");
  printLine("  vanta console   Start the gateway and open the Operator Console");
  printLine("  vanta doctor    Check that everything is ready");
  return 0;
}

async function startForeground(
  layout: HomeLayout,
  flags: CliFlags,
  token: string
): Promise<number> {
  writePidFile(layout.pidPath, process.pid);
  writeEndpointFile(layout.endpointPath, {
    pid: process.pid,
    host: flags.host,
    port: flags.port ?? DEFAULT_PORT,
  });
  const gateway = resolveBuiltOrSource(
    "packages/gateway/dist/index.js",
    "packages/gateway/src/index.ts"
  );
  const child = spawn(gateway.command, gateway.args, {
    stdio: "inherit",
    env: gatewayEnv(layout, flags, token),
    windowsHide: true,
  });

  const shutdown = (): void => {
    if (child.pid && isPidAlive(child.pid)) {
      terminateProcess(child.pid, { force: false });
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const code: number = await new Promise((resolve) => {
    child.on("exit", (exitCode, signal) => {
      if (signal) resolve(1);
      else resolve(exitCode ?? 1);
    });
  });
  removePidFile(layout.pidPath);
  return code;
}

async function cmdStart(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;

  const existing = livePid(layout);
  if (existing !== null && existing !== process.pid) {
    return fail(
      `Gateway is already running (PID ${existing}). Run 'vanta stop' first.`,
      flags.json,
      { pid: existing }
    );
  }

  const token = readToken(layout.tokenPath);

  if (flags.foreground) {
    return startForeground(layout, flags, token);
  }

  const started = await startDetached(layout, flags, token);
  if (!started.ok) return fail(started.message, flags.json);

  const payload = {
    ok: true,
    pid: started.pid,
    url: bindUrl(flags.host, flags.port ?? DEFAULT_PORT),
    home: layout.home,
    logPath: layout.logPath,
  };
  if (flags.json) {
    printJson(payload);
  } else {
    printLine(`Gateway started at ${payload.url} (PID ${payload.pid})`);
    printLine(`Logs: ${layout.logPath}`);
  }
  return 0;
}

/** Starts the background gateway and waits until it answers. Prints nothing. */
async function startDetached(
  layout: HomeLayout,
  flags: CliFlags,
  token: string
): Promise<StartResult> {
  const port = flags.port ?? DEFAULT_PORT;
  const cli = resolveBuiltOrSource(
    "packages/cli/dist/bin.js",
    "packages/cli/src/bin.ts"
  );
  const logFd = fs.openSync(layout.logPath, "a", SECRET_FILE_MODE);
  try {
    fs.chmodSync(layout.logPath, SECRET_FILE_MODE);
  } catch {
    // best-effort
  }

  const childArgs = [
    ...cli.args,
    "start",
    "--foreground",
    "--home",
    layout.home,
    "--host",
    flags.host,
    "--port",
    String(port),
  ];
  const child = spawn(cli.command, childArgs, {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: gatewayEnv(layout, flags, token),
    windowsHide: true,
  });
  fs.closeSync(logFd);
  if (!child.pid) {
    return { ok: false, message: "Failed to spawn the gateway process." };
  }
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  child.unref();
  writePidFile(layout.pidPath, child.pid);

  try {
    await waitForHealth(flags.host, port, undefined, () => !exited);
    if (exited || !isPidAlive(child.pid)) {
      throw new Error(
        `Gateway process exited before becoming ready. See ${layout.logPath}.`
      );
    }
  } catch (err: unknown) {
    terminateProcess(child.pid, { force: true });
    removePidFile(layout.pidPath);
    const logTail = fs.existsSync(layout.logPath)
      ? fs.readFileSync(layout.logPath, "utf8").trim().split("\n").slice(-8).join("\n")
      : "";
    const message =
      err instanceof Error ? err.message : "Gateway failed to become ready.";
    return {
      ok: false,
      message: (logTail ? `${message}\n${logTail}` : message).replaceAll(token, "[redacted]"),
    };
  }

  return { ok: true, pid: child.pid };
}

async function cmdStop(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const pid = readPidFile(layout.pidPath);
  if (pid === null) {
    const payload = { ok: true, stopped: true, alreadyStopped: true, home: layout.home };
    if (flags.json) printJson(payload);
    else printLine("Gateway is already stopped.");
    return 0;
  }

  if (!isPidAlive(pid)) {
    removePidFile(layout.pidPath);
    const payload = {
      ok: true,
      stopped: true,
      alreadyStopped: true,
      stalePid: pid,
      home: layout.home,
    };
    if (flags.json) printJson(payload);
    else printLine(`Removed stale PID file for process ${pid}. Gateway is stopped.`);
    return 0;
  }

  const stopped = terminateProcess(pid, { force: false });
  if (!stopped.ok) {
    return fail(stopped.message, flags.json);
  }

  let exited = stopped.alreadyExited ? true : await waitForExit(pid, 4000);
  if (!exited && flags.force) {
    terminateProcess(pid, { force: true });
    exited = await waitForExit(pid, 2000);
  }

  if (!exited) {
    const hint =
      process.platform === "win32"
        ? `Gateway PID ${pid} did not exit. Re-run with --force to terminate it.`
        : `Gateway PID ${pid} did not exit after SIGTERM. Re-run with --force to send SIGKILL.`;
    return fail(hint, flags.json, { pid });
  }

  removePidFile(layout.pidPath);
  const payload = { ok: true, stopped: true, pid, home: layout.home };
  if (flags.json) printJson(payload);
  else printLine(`Gateway stopped (PID ${pid}).`);
  return 0;
}

async function cmdStatus(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const pid = livePid(layout);
  const port = flags.port ?? DEFAULT_PORT;
  let health: Awaited<ReturnType<typeof fetchHealth>> | null = null;
  let healthError: string | undefined;
  if (pid !== null) {
    try {
      health = await fetchHealth(flags.host, port);
    } catch (err: unknown) {
      healthError = err instanceof Error ? err.message : String(err);
    }
  }

  const lockdownActive = Boolean(
    health?.lockdown?.active ?? health?.integrity?.lockdown?.active
  );
  const running = pid !== null;
  const payload = {
    ok: true,
    running,
    state: running ? "running" : "stopped",
    pid,
    url: bindUrl(flags.host, port),
    home: layout.home,
    health: health
      ? { ok: health.ok ?? false, status: health.status ?? "unknown" }
      : null,
    healthError: healthError ?? null,
    integrityLockdown: running ? lockdownActive : false,
    integrity: health?.integrity ?? null,
  };

  if (flags.json) {
    printJson(payload);
    return running && healthError ? 1 : 0;
  }

  printLine(`State: ${payload.state}`);
  printLine(`Home: ${layout.home}`);
  printLine(`URL: ${payload.url}`);
  printLine(`PID: ${pid ?? "none"}`);
  if (health) {
    printLine(`Health: ${health.status ?? (health.ok ? "ok" : "unhealthy")}`);
    printLine(`Integrity lockdown: ${lockdownActive ? "active" : "inactive"}`);
  } else if (running) {
    printLine(`Health: unreachable (${healthError})`);
  }
  return running && healthError ? 1 : 0;
}

async function cmdDoctor(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const { host, port, pid, recorded } = resolveEndpoint(layout, flags);
  const report = await runDoctorChecks({
    layout,
    gateway: { host, port, pid, recordedPort: recorded?.port ?? null },
    offline: flags.offline,
  });
  if (flags.json) {
    printJson(report);
  } else {
    printLine(formatDoctorReport(report));
  }
  return report.ok ? 0 : 1;
}

async function cmdTokenRotate(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;

  const token = generateToken();
  writeSecretFile(layout.tokenPath, `${token}\n`);

  if (fs.existsSync(layout.auditDbPath)) {
    const audit = new AuditLog(layout.auditDbPath);
    try {
      audit.append({
        sessionId: "cli",
        agentId: "operator",
        toolName: "token.rotate",
        hookId: "cli",
        outcome: "allow",
        code: "TOKEN_ROTATED",
        reason: "Gateway token rotated",
      });
    } finally {
      audit.close();
    }
  }

  const running = livePid(layout) !== null;
  if (flags.restart && running) {
    const stopCode = await cmdStop(layout, flags);
    if (stopCode !== 0) return stopCode;
    const startCode = await cmdStart(layout, flags);
    if (startCode !== 0) return startCode;
  }

  const payload = {
    ok: true,
    tokenPath: layout.tokenPath,
    restarted: Boolean(flags.restart && running),
    restartRequired: running && !flags.restart,
    ...(flags.showToken ? { token } : {}),
  };
  if (flags.json) {
    printJson(payload);
    return 0;
  }
  printLine(`Rotated gateway token at ${layout.tokenPath}`);
  if (flags.showToken) printLine(`Gateway token: ${token}`);
  if (payload.restarted) {
    printLine("Running gateway was restarted with the new token.");
  } else if (payload.restartRequired) {
    printLine("A running gateway must be restarted to pick up the new token:");
    printLine("  vanta stop && vanta start");
  }
  return 0;
}

async function cmdAcp(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const token = readToken(layout.tokenPath);
  const port = flags.port ?? DEFAULT_PORT;
  const acp = resolveBuiltOrSource(
    "packages/acp-server/dist/main.js",
    "packages/acp-server/src/main.ts"
  );
  const child = spawn(acp.command, acp.args, {
    stdio: "inherit",
    env: {
      ...process.env,
      VANTA_HOME: layout.home,
      VANTA_WORKSPACE: layout.workspace,
      VANTA_HOST: flags.host,
      VANTA_PORT: String(port),
      VANTA_GATEWAY_TOKEN: token,
      VANTA_GATEWAY_URL: `ws://${flags.host}:${port}/?token=${encodeURIComponent(token)}`,
    },
  });
  const code: number = await new Promise((resolve) => {
    child.on("exit", (exitCode, signal) => {
      if (signal) resolve(1);
      else resolve(exitCode ?? 1);
    });
  });
  return code;
}

function loadHomeSettings(layout: HomeLayout) {
  const store = new SettingsStore(layout.workspace, layout.settingsPath);
  return store.loadSync();
}

async function cmdProvidersList(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const settings = loadHomeSettings(layout);
  const listed = listProviders(settings, { homeDir: layout.home, env: process.env });
  const active = resolveActiveProvider(settings, {
    homeDir: layout.home,
    env: process.env,
  });
  const payload = {
    ok: true,
    home: layout.home,
    activeId: listed.activeId,
    active: {
      id: active.id,
      kind: active.kind,
      baseUrl: active.baseUrl,
      model: active.model,
      source: active.source,
      secretStatus: active.secretStatus,
      roles: active.roles,
      declaredHosts: active.declaredHosts,
    },
    fallbackChains: listed.fallbackChains,
    entries: listed.entries,
  };
  if (flags.json) {
    printJson(payload);
    return 0;
  }
  printLine(`Active provider: ${listed.activeId} (${active.source})`);
  for (const entry of listed.entries) {
    const marker = entry.id === listed.activeId ? "*" : " ";
    printLine(
      `${marker} ${entry.id}  ${entry.label}  ${entry.kind}  ${entry.model}  roles=${entry.roles.join(",")}  secret=${entry.secretStatus}`
    );
  }
  return 0;
}

async function cmdProvidersRoles(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const settings = loadHomeSettings(layout);
  const listed = listProviderRoles(settings);
  if (flags.json) {
    printJson({ ok: true, home: layout.home, ...listed });
    return 0;
  }
  for (const [role, info] of Object.entries(listed.roles)) {
    printLine(
      `${role}: chain=${info.chain.join(" -> ") || "(none)"} providers=${info.providers.join(",") || "(none)"}`
    );
  }
  return 0;
}

async function cmdProvidersTest(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;
  const settings = loadHomeSettings(layout);
  const providerId = rest[0]?.trim() || undefined;
  const resolved = resolveActiveProvider(settings, {
    homeDir: layout.home,
    env: process.env,
    providerId,
  });
  if (
    resolved.kind !== "mock" &&
    resolved.apiKeyRef &&
    resolved.secretStatus !== "resolved" &&
    resolved.secretStatus !== "none"
  ) {
    return fail(`Provider secret is ${resolved.secretStatus}.`, flags.json, {
      providerId: resolved.id,
      secretStatus: resolved.secretStatus,
    });
  }
  if (resolved.kind !== "mock") {
    assertDeclaredOutboundHost(
      resolved.baseUrl,
      resolved.declaredHosts,
      resolved.id
    );
  }
  const result = await testProviderConnection({
    baseUrl: resolved.baseUrl,
    model: resolved.model,
    kind: resolved.kind === "mock" ? "mock" : "openai-compatible",
    apiKey: resolved.apiKey,
    timeoutMs: resolved.timeoutMs ?? 5_000,
  });
  const payload = {
    ok: result.ok,
    providerId: resolved.id,
    model: result.model,
    latencyMs: result.latencyMs,
    ...(result.error ? { error: result.error } : {}),
  };
  if (flags.json) {
    printJson(payload);
  } else if (result.ok) {
    printLine(
      `Provider ${resolved.id} reachable (${result.latencyMs}ms, model ${result.model}).`
    );
  } else {
    printError(result.error ?? `Provider ${resolved.id} test failed.`);
  }
  return result.ok ? 0 : 1;
}

async function cmdAuditVerify(layout: HomeLayout, flags: CliFlags): Promise<number> {
  const dbPath = flags.db ? path.resolve(flags.db) : layout.auditDbPath;
  if (!fs.existsSync(dbPath)) {
    return fail(`Audit database not found: ${dbPath}`, flags.json);
  }
  const audit = verifyAuditDb(dbPath);
  const sources =
    flags.db === undefined ? verifySourcesDb(layout.sourcesDbPath) : { ok: true, present: false, badSourceIds: [] as string[] };
  const ok = audit.ok && sources.ok;
  const payload = {
    ok,
    audit: {
      ok: audit.ok,
      count: audit.count,
      brokenAt: audit.brokenAt ?? null,
      path: dbPath,
    },
    sources: {
      ok: sources.ok,
      present: sources.present,
      badSourceIds: sources.badSourceIds,
      path: layout.sourcesDbPath,
    },
  };
  if (flags.json) {
    printJson(payload);
  } else if (ok) {
    printLine(`Audit chain verified (${audit.count} events).`);
    if (sources.present) printLine("Validated sources integrity verified.");
  } else {
    if (!audit.ok) {
      printError(
        `Audit chain verification failed${audit.brokenAt ? ` at row ${audit.brokenAt}` : ""}.`
      );
    }
    if (!sources.ok) {
      printError(
        `Validated sources integrity failed for ${sources.badSourceIds.join(", ") || "unknown sources"}.`
      );
    }
  }
  return ok ? 0 : 1;
}

async function cmdRollback(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const missing = requireInitialized(layout, flags.json);
  if (missing !== null) return missing;

  if (!fs.existsSync(layout.auditDbPath)) {
    return fail(
      `Audit database not found: ${layout.auditDbPath}. Start the gateway once or restore from a known database.`,
      flags.json
    );
  }

  const audit = new AuditLog(layout.auditDbPath);
  try {
    const store = new SnapshotStore({
      workspaceRoot: layout.workspace,
      auditLog: audit,
    });

    if (flags.list) {
      const snapshots = store.listSnapshots();
      if (flags.json) {
        printJson({ ok: true, snapshots });
      } else if (snapshots.length === 0) {
        printLine("No snapshots found.");
      } else {
        for (const snapshot of snapshots) {
          printLine(`${snapshot.id}  ${snapshot.path}  ${snapshot.createdAt}`);
        }
      }
      return 0;
    }

    const snapshotId = rest[0]?.trim();
    if (!snapshotId) {
      return fail("Usage: vanta rollback <snapshotId> | vanta rollback --list", flags.json);
    }

    const result = await restoreSnapshot(snapshotId, {
      workspaceRoot: layout.workspace,
      auditLog: audit,
      sessionId: "cli",
      agentId: "operator",
    });

    if (result.restored) {
      const payload = { ok: true, ...result };
      if (flags.json) printJson(payload);
      else printLine(`Restored snapshot ${result.snapshotId} for ${result.path}`);
      return 0;
    }

    const payload = { ok: false, ...result };
    if (flags.json) printJson(payload);
    else printError(`${result.code}: ${result.reason}`);
    return 1;
  } finally {
    audit.close();
  }
}

interface SkillValidateRecord {
  name: string;
  layer: SkillLayer | "path";
  path: string;
  ok: boolean;
  errors: string[];
}

async function cmdSkillsValidate(
  layout: HomeLayout,
  flags: CliFlags,
  rest: string[]
): Promise<number> {
  const explicitPath = rest[0]?.trim();
  const records: SkillValidateRecord[] = [];
  const roots: Array<{ layer: SkillLayer | "path"; path: string; present: boolean }> =
    [];

  if (explicitPath) {
    const resolved = await resolveValidateTarget(explicitPath);
    if (resolved.kind === "missing") {
      return fail(`Skill path not found: ${resolved.path}`, flags.json);
    }
    if (resolved.kind === "skill") {
      const validated = await validateSkillDirectory(resolved.skillDir);
      records.push({
        name: validated.name,
        layer: "path",
        path: path.join(resolved.skillDir, "SKILL.md"),
        ok: validated.ok,
        errors: validated.ok ? [] : validated.errors,
      });
      roots.push({ layer: "path", path: resolved.skillDir, present: true });
    } else {
      roots.push({ layer: "path", path: resolved.skillsRoot, present: true });
      const entries = await validateSkillsRoot(resolved.skillsRoot);
      for (const entry of entries) {
        records.push({
          name: entry.name,
          layer: "path",
          path: entry.path,
          ok: entry.ok,
          errors: entry.errors,
        });
      }
    }
  } else {
    const missing = requireInitialized(layout, flags.json);
    if (missing !== null) return missing;
    const layered = resolveLayeredSkillRoots({
      workspaceRoot: layout.workspace,
      homeDir: layout.home,
      bundledSkillsDir: process.env.VANTA_BUNDLED_SKILLS,
      userSkillsDir: process.env.VANTA_USER_SKILLS,
      agentSkillsDir: process.env.VANTA_AGENT_SKILLS_DIR,
    });
    const ordered: SkillLayer[] = ["bundled", "user", "workspace", "agent"];
    for (const layer of ordered) {
      const rootPath = layered[layer];
      if (!rootPath) continue;
      const present = fs.existsSync(rootPath);
      roots.push({ layer, path: rootPath, present });
      if (!present) continue;
      const entries = await validateSkillsRoot(rootPath);
      for (const entry of entries) {
        records.push({
          name: entry.name,
          layer,
          path: entry.path,
          ok: entry.ok,
          errors: entry.errors,
        });
      }
    }
  }

  const invalidSkills = records
    .filter((record) => !record.ok)
    .map((record) => ({
      name: record.name,
      layer: record.layer,
      path: record.path,
      errors: record.errors,
    }));
  const skills = records
    .filter((record) => record.ok)
    .map((record) => ({
      name: record.name,
      layer: record.layer,
      path: record.path,
    }));
  const ok = invalidSkills.length === 0;
  const payload = {
    ok,
    roots,
    skills,
    invalidSkills,
    checked: records.length,
  };

  if (flags.json) {
    printJson(payload);
    return ok ? 0 : 1;
  }

  if (records.length === 0) {
    printLine("No skills found to validate.");
    return 0;
  }

  for (const record of records) {
    if (record.ok) {
      printLine(`PASS  ${record.layer}  ${record.name}`);
    } else {
      printLine(`FAIL  ${record.layer}  ${record.name}`);
      for (const error of record.errors) {
        printLine(`  - ${error}`);
      }
    }
  }
  printLine(
    ok
      ? `Validated ${records.length} skill${records.length === 1 ? "" : "s"}.`
      : `${invalidSkills.length} skill${invalidSkills.length === 1 ? "" : "s"} failed validation.`
  );
  return ok ? 0 : 1;
}

export interface CliDeps {
  /** Replaces the operating system's browser opener (tests). */
  openBrowser?: ConsoleDeps["openBrowser"];
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err: unknown) {
    printError(err instanceof Error ? err.message : String(err));
    return 1;
  }

  const { command, flags, rest } = parsed;
  if (flags.help || command.length === 0) {
    printLine(HELP_TEXT.trimEnd());
    return flags.help || command.length === 0 ? 0 : 1;
  }

  const layout = layoutFor(resolveHomeDir(flags.home));
  const key = command.join(" ");

  try {
    switch (key) {
      case "init":
        return await cmdInit(layout, flags);
      case "console": {
        const uninitialized = requireInitialized(layout, flags.json);
        if (uninitialized !== null) return uninitialized;
        return await cmdConsole(layout, flags, resolveEndpoint(layout, flags), {
          startGateway: (host, port, token) =>
            startDetached(layout, { ...flags, host, port }, token),
          ...deps,
        });
      }
      case "start":
        return await cmdStart(layout, flags);
      case "stop":
        return await cmdStop(layout, flags);
      case "status":
        return await cmdStatus(layout, flags);
      case "doctor":
        return await cmdDoctor(layout, flags);
      case "token rotate":
        return await cmdTokenRotate(layout, flags);
      case "acp":
        return await cmdAcp(layout, flags);
      case "audit verify":
        return await cmdAuditVerify(layout, flags);
      case "providers list":
        return await cmdProvidersList(layout, flags);
      case "providers roles":
        return await cmdProvidersRoles(layout, flags);
      case "providers test":
        return await cmdProvidersTest(layout, flags, rest);
      case "rollback":
        return await cmdRollback(layout, flags, rest);
      case "skills validate":
        return await cmdSkillsValidate(layout, flags, rest);
      case "skills import": {
        const { cmdSkillsImport } = await import("./skillsImport.js");
        return await cmdSkillsImport(layout, flags, rest);
      }
      case "index keygen":
      case "index keys":
      case "index sign":
      case "index verify": {
        const { cmdIndex } = await import("./indexCmd.js");
        return await cmdIndex(layout, flags, command[1] ?? "", rest);
      }
      case "plugins init":
        return await cmdPluginsInit(flags, rest);
      case "plugins list":
        return await cmdPluginsList(layout, flags);
      case "plugins inspect":
        return await cmdPluginsInspect(layout, flags, rest);
      case "plugins validate":
        return await cmdPluginsValidate(flags, rest);
      case "plugins install":
        return await cmdPluginsInstall(layout, flags, rest);
      case "plugins enable":
        return await cmdPluginsEnable(layout, flags, rest);
      case "plugins disable":
        return await cmdPluginsDisable(layout, flags, rest);
      case "plugins remove":
        return await cmdPluginsRemove(layout, flags, rest);
      case "plugins health":
        return await cmdPluginsHealth(layout, flags, rest);
      case "persistent list":
      case "persistent status":
      case "persistent pause":
      case "persistent resume":
      case "persistent stop":
      case "persistent plan":
      case "persistent checkpoints":
      case "persistent rollback":
        return await cmdPersistent(layout, flags, command[1] ?? "", rest);
      case "workflow bind":
      case "workflow unbind":
      case "workflow list":
      case "workflow validate":
      case "workflow run":
      case "workflow runs":
      case "workflow status":
        return await cmdWorkflow(layout, flags, command[1] ?? "", rest);
      case "vcs worktrees list":
      case "vcs worktrees diff":
      case "vcs worktrees remove":
        return await cmdVcs(layout, flags, "worktrees", [
          command[2] ?? "",
          ...rest,
        ]);
      case "vcs push":
        return await cmdVcs(layout, flags, "push", rest);
      case "subagents list":
      case "subagents status":
      case "subagents kill":
      case "subagents kill-all":
        return await cmdSubagents(layout, flags, command[1] ?? "", rest);
      case "evidence list":
      case "evidence get":
      case "evidence verify":
        return await cmdEvidence(layout, flags, command[1] ?? "", rest);
      case "artifacts list":
      case "artifacts get":
      case "artifacts verify":
        return await cmdArtifacts(layout, flags, command[1] ?? "", rest);
      case "channels list":
      case "channels send":
      case "channels receipts":
        return await cmdChannels(layout, flags, command[1] ?? "", rest);
      case "bots":
      case "bots export":
      case "bots preview":
      case "bots import":
      case "bots clone":
      case "bots impact":
      case "bots delete":
      case "bots policy":
      case "bots skills":
      case "bots list":
      case "bots get":
      case "bots create":
      case "bots update":
      case "bots pause":
      case "bots resume":
      case "bots archive":
      case "bots restore": {
        const { cmdBots } = await import("./bots.js");
        return await cmdBots(layout, flags, command[1] ?? "", rest);
      }
      case "agents list":
      case "agents show":
      case "agents create":
      case "agents delete":
      case "agents routes":
      case "agents resolve":
      case "agents send":
      case "agents messages":
      case "agents messages list":
      case "agents messages get":
      case "agents messages ack": {
        const { cmdAgents } = await import("./agents.js");
        const action =
          command[1] === "messages" ? "messages" : (command[1] ?? "");
        const messageRest =
          command[1] === "messages"
            ? [command[2] ?? "list", ...rest]
            : rest;
        return await cmdAgents(layout, flags, action, messageRest);
      }
      case "observe timeline":
      case "observe costs": {
        const { cmdObserve } = await import("./observe.js");
        return await cmdObserve(layout, flags, command[1] ?? "");
      }
      case "scheduler list":
      case "scheduler create":
      case "scheduler update":
      case "scheduler trigger":
      case "scheduler preview":
      case "scheduler history":
      case "scheduler receipts":
      case "scheduler missed":
        return await cmdScheduler(layout, flags, command[1] ?? "");
      case "improve lessons list":
      case "improve lessons search":
      case "improve lessons get":
      case "improve lessons show":
      case "improve lessons archive":
        return await cmdImproveLessons(layout, flags, command[2] ?? "", rest);
      case "improve probes list":
      case "improve probes status":
      case "improve probes kill":
      case "improve probes kill-all":
        return await cmdImproveProbes(layout, flags, command[2] ?? "", rest);
      case "improve candidates list":
      case "improve candidates get":
      case "improve candidates show":
      case "improve candidates approve":
      case "improve candidates reject":
      case "improve proposals list":
      case "improve proposals get":
      case "improve proposals show":
      case "improve proposals approve":
      case "improve proposals reject":
        return await cmdImproveCandidates(layout, flags, command[2] ?? "", rest);
      case "improve promotions list":
      case "improve promotions get":
      case "improve promotions show":
      case "improve promotions promote":
      case "improve promotions approve":
      case "improve promotions rollback":
      case "improve promotions reject":
        return command[2] === "reject"
          ? await cmdImproveCandidates(layout, flags, "reject", rest)
          : await cmdImprovePromotions(layout, flags, command[2] ?? "", rest);
      case "improve evidence list":
      case "improve evidence get":
      case "improve evidence show":
        return await cmdImproveEvidence(layout, flags, command[2] ?? "", rest);
      case "improve demo":
      case "demo d5":
        return await cmdImproveDemo(flags);
      case "token":
        return fail("Usage: vanta token rotate", flags.json);
      case "audit":
        return fail("Usage: vanta audit verify", flags.json);
      case "providers":
        return fail(
          "Usage: vanta providers list | vanta providers roles | vanta providers test [id]",
          flags.json
        );
      case "skills":
        return fail(
          "Usage: vanta skills validate [path] | vanta skills import <sourceDir> [--target <dir>] [--dry-run] [--strict]",
          flags.json
        );
      case "index":
        return fail("Usage: vanta index keygen | keys | sign | verify", flags.json);
      case "plugins":
        return fail(
          "Usage: vanta plugins init <dir> | list | inspect <id> | validate <dir> | install <dir> | enable <id> | disable <id> | remove <id> | health [id]",
          flags.json
        );
      case "persistent":
        return fail(
          "Usage: vanta persistent list | status <sessionId> | pause <sessionId> | resume <sessionId> | stop <sessionId> | plan <sessionId> | checkpoints <sessionId> | rollback <sessionId> --round <n>",
          flags.json
        );
      case "workflow":
        return fail(
          "Usage: vanta workflow list | validate <file> | run <file> | runs | status <runId>",
          flags.json
        );
      case "vcs":
      case "vcs worktrees":
        return fail(
          "Usage: vanta vcs worktrees list | diff <runId> | remove <runId> | vanta vcs push <runId>",
          flags.json
        );
      case "subagents":
        return fail(
          "Usage: vanta subagents list | status <id> | kill <id> | kill-all",
          flags.json
        );
      case "evidence":
        return fail("Usage: vanta evidence list | get <id> | verify [id]", flags.json);
      case "artifacts":
        return fail("Usage: vanta artifacts list | get <id> | verify [id]", flags.json);
      case "channels":
        return fail(
          "Usage: vanta channels list | send <channelId> <recipient> <text> | receipts [channelId]",
          flags.json
        );
      case "agents":
        return fail(
          "Usage: vanta agents list | show <id> | create <id> | delete <id> | routes | resolve | send <from> <to> <text> | messages list|get|ack",
          flags.json
        );
      case "observe":
        return fail(
          "Usage: vanta observe timeline [--run id] [--agent id] | costs [--agent id] [--since iso]",
          flags.json
        );
      case "scheduler":
        return fail(
          "Usage: vanta scheduler history [--job id] [--status status] [--limit n] | receipts [--job id] [--receipt id] | missed [--job id] [--reconcile]",
          flags.json
        );
      case "improve":
        return fail(
          "Usage: vanta improve lessons|evidence|candidates|promotions|probes|demo",
          flags.json
        );
      case "improve lessons":
        return fail(
          "Usage: vanta improve lessons list | search <query> | show <id> | archive <id>",
          flags.json
        );
      case "improve probes":
        return fail(
          "Usage: vanta improve probes list | status <id> | kill <id> | kill-all",
          flags.json
        );
      case "improve candidates":
      case "improve proposals":
        return fail(
          "Usage: vanta improve candidates list | show <id> | approve <id> | reject <id>",
          flags.json
        );
      case "improve promotions":
        return fail(
          "Usage: vanta improve promotions list | show <id> | approve <candidateId> | rollback <promotionId>",
          flags.json
        );
      case "improve evidence":
        return fail("Usage: vanta improve evidence list | show <id>", flags.json);
      case "demo":
        return fail("Usage: vanta demo d5", flags.json);
      default: {
        return fail(`Unknown command: ${key}\n\n${HELP_TEXT}`, flags.json);
      }
    }
  } catch (err: unknown) {
    return fail(err instanceof Error ? err.message : String(err), flags.json);
  }
}

// Keep a short pause helper available for tests that poll process state.
export { sleep };
