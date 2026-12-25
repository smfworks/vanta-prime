import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import Database from "better-sqlite3";
import {
  SettingsStore,
  parseSecretRef,
  resolveActiveProvider,
  resolveSecretRef,
  testProviderConnection,
  type FetchLike,
  type ProviderSettingsLike,
} from "@vanta-prime/policy";
import { probeGateway, type GatewayProbe } from "./console.js";
import { fetchConsoleStatus, gatewayOrigin } from "./health.js";
import { DEFAULT_HOST, DEFAULT_PORT, isInitialized, posixMode, type HomeLayout } from "./home.js";
import { verifyAuditDb } from "./integrity.js";
import { repoRoot } from "./proc.js";

export type DoctorStatus = "pass" | "warn" | "fail";

export interface DoctorCheckResult {
  id: string;
  name: string;
  status: DoctorStatus;
  summary: string;
  remediation?: string;
}

export interface DoctorReport {
  ok: boolean;
  home: string;
  checks: DoctorCheckResult[];
}

export interface CommandProbeResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface DoctorProbes {
  nodeVersion?: () => string;
  runCommand?: (
    command: string,
    args: string[],
    timeoutMs: number
  ) => CommandProbeResult;
  fetch?: FetchLike;
  env?: NodeJS.ProcessEnv;
}

export interface RunDoctorChecksOptions {
  layout: HomeLayout;
  offline?: boolean;
  platform?: NodeJS.Platform;
  probes?: DoctorProbes;
  /** Defaults to a stopped gateway on the default address. */
  gateway?: DoctorGateway;
}

export interface DoctorGateway {
  host: string;
  port: number;
  /** The gateway process this home started, if it is alive. */
  pid: number | null;
  /** The port that process was started on, if known. */
  recordedPort: number | null;
}

const PNPM_TIMEOUT_MS = 3_000;
const DOCKER_TIMEOUT_MS = 3_000;
const PROVIDER_TIMEOUT_MS = 5_000;
const SQLITE_SUFFIXES = [".sqlite", ".db", ".sqlite3"];

function defaultRunCommand(
  command: string,
  args: string[],
  timeoutMs: number
): CommandProbeResult {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    shell: process.platform === "win32",
    windowsHide: true,
  });
  if (result.error) {
    return {
      ok: false,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      error: result.error.message,
    };
  }
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function ownerOnly(mode: number): boolean {
  return (mode & 0o077) === 0;
}

function formatMode(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}

function checkRuntime(probes: DoctorProbes): DoctorCheckResult {
  const nodeVersion = probes.nodeVersion?.() ?? process.versions.node;
  const major = Number(nodeVersion.split(".")[0]);
  const nodeOk = Number.isInteger(major) && major >= 22;
  const runCommand = probes.runCommand ?? defaultRunCommand;
  const pnpm = runCommand("pnpm", ["--version"], PNPM_TIMEOUT_MS);
  const pnpmVersion = pnpm.stdout.trim();

  if (!nodeOk) {
    return {
      id: "runtime",
      name: "Node.js & pnpm",
      status: "fail",
      summary: `Node.js >= 22 is required (found ${nodeVersion}).`,
      remediation: "Install Node.js 22 or newer, then re-run vanta doctor.",
    };
  }

  if (!pnpm.ok || !pnpmVersion) {
    return {
      id: "runtime",
      name: "Node.js & pnpm",
      status: "fail",
      summary: `Node.js ${nodeVersion} is supported, but pnpm is not available on PATH.`,
      remediation:
        "Install pnpm 9+ (for example: corepack enable && corepack prepare pnpm@10 --activate) and re-run vanta doctor.",
    };
  }

  return {
    id: "runtime",
    name: "Node.js & pnpm",
    status: "pass",
    summary: `Node.js ${nodeVersion}; pnpm ${pnpmVersion}.`,
  };
}

function inspectSecretPath(
  filePath: string,
  label: string,
  platform: NodeJS.Platform = process.platform
): { status: DoctorStatus; summary: string; remediation?: string } | null {
  const mode = posixMode(filePath);
  if (mode === null) {
    return {
      status: "fail",
      summary: `${label} is missing: ${filePath}.`,
      remediation:
        platform === "win32"
          ? `Create ${filePath} with owner-only access.`
          : `Create ${filePath} with owner-only permissions (chmod 600).`,
    };
  }
  if (platform !== "win32" && !ownerOnly(mode)) {
    return {
      status: "fail",
      summary: `${label} ${filePath} has mode ${formatMode(mode)}; group- or world-readable secret files are not allowed.`,
      remediation: `chmod 600 ${filePath}`,
    };
  }
  return null;
}

function collectFileSecretPaths(
  settings: ProviderSettingsLike,
  homeDir: string
): string[] {
  const entries = settings.providers?.entries ?? [];
  const paths: string[] = [];
  for (const entry of entries) {
    if (!entry.apiKeyRef) continue;
    try {
      const parsed = parseSecretRef(entry.apiKeyRef);
      if (parsed.scheme !== "file") continue;
      const expanded =
        parsed.filePath === "~"
          ? homeDir
          : parsed.filePath.startsWith("~/")
            ? path.join(homeDir, parsed.filePath.slice(2))
            : parsed.filePath;
      paths.push(path.isAbsolute(expanded) ? expanded : path.resolve(homeDir, expanded));
    } catch {
      // Invalid refs are reported by the provider check.
    }
  }
  return paths;
}

function loadSettings(layout: HomeLayout): {
  settings: ProviderSettingsLike | null;
  error?: string;
} {
  if (!fs.existsSync(layout.settingsPath)) {
    return { settings: null };
  }
  try {
    const store = new SettingsStore(layout.workspace, layout.settingsPath);
    return { settings: store.loadSync() };
  } catch (err: unknown) {
    return {
      settings: null,
      error: err instanceof Error ? err.message : "settings.json could not be loaded.",
    };
  }
}

export function checkPermissions(
  layout: HomeLayout,
  platform: NodeJS.Platform = process.platform
): DoctorCheckResult {
  if (!isInitialized(layout)) {
    return {
      id: "permissions",
      name: "Token & Secret File Permissions",
      status: "warn",
      summary: `Vanta Prime is not initialized at ${layout.home}.`,
      remediation: "Run 'vanta init' to create the home directory, gateway token, and settings.",
    };
  }

  const failures: string[] = [];
  const remediations: string[] = [];

  const tokenIssue = inspectSecretPath(layout.tokenPath, "Gateway token", platform);
  if (tokenIssue) {
    failures.push(tokenIssue.summary);
    if (tokenIssue.remediation) remediations.push(tokenIssue.remediation);
  }

  const dataMode = posixMode(layout.dataDir);
  if (dataMode === null) {
    failures.push(`Data directory is missing: ${layout.dataDir}.`);
    remediations.push(
      platform === "win32"
        ? `Create ${layout.dataDir} with owner-only access.`
        : `mkdir -p ${layout.dataDir} && chmod 700 ${layout.dataDir}`
    );
  } else if (platform !== "win32" && !ownerOnly(dataMode)) {
    failures.push(
      `Data directory ${layout.dataDir} has mode ${formatMode(dataMode)}; expected owner-only permissions.`
    );
    remediations.push(`chmod 700 ${layout.dataDir}`);
  }

  const loaded = loadSettings(layout);
  if (loaded.settings) {
    for (const secretPath of collectFileSecretPaths(loaded.settings, layout.home)) {
      const issue = inspectSecretPath(secretPath, "Provider secret file", platform);
      if (issue) {
        failures.push(issue.summary);
        if (issue.remediation) remediations.push(issue.remediation);
      }
    }
  }

  if (failures.length > 0) {
    return {
      id: "permissions",
      name: "Token & Secret File Permissions",
      status: "fail",
      summary: failures.join(" "),
      remediation: remediations.join("; "),
    };
  }

  return {
    id: "permissions",
    name: "Token & Secret File Permissions",
    status: "pass",
    summary:
      platform === "win32"
        ? "Gateway token, data directory, and configured file secret refs are present (POSIX mode-bit checks skipped on Windows)."
        : "Gateway token, data directory, and configured file secret refs are owner-only.",
  };
}

async function checkProvider(
  layout: HomeLayout,
  offline: boolean,
  probes: DoctorProbes
): Promise<DoctorCheckResult> {
  if (!isInitialized(layout) || !fs.existsSync(layout.settingsPath)) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "warn",
      summary: "No model provider is configured yet.",
      remediation: "Run 'vanta init', then configure a provider in settings.json or the Setup Wizard.",
    };
  }

  const loaded = loadSettings(layout);
  if (loaded.error || !loaded.settings) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "fail",
      summary: loaded.error ?? "settings.json could not be loaded.",
      remediation: "Fix settings.json so providers can be loaded, then re-run vanta doctor.",
    };
  }

  const settings = loaded.settings;
  if (!settings.providers || settings.providers.entries.length === 0) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "warn",
      summary: "No model provider is configured yet.",
      remediation: "Add a provider entry to settings.json or complete the Setup Wizard.",
    };
  }

  const env = probes.env ?? process.env;
  let resolved;
  try {
    resolved = resolveActiveProvider(settings, {
      homeDir: layout.home,
      env,
      applyEnvOverrides: true,
    });
  } catch (err: unknown) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "fail",
      summary: err instanceof Error ? err.message : "Active provider could not be resolved.",
      remediation: "Fix the active provider configuration in settings.json.",
    };
  }

  if (resolved.apiKeyRef) {
    const secret = resolveSecretRef(resolved.apiKeyRef, {
      env,
      homeDir: layout.home,
    });
    if (!secret.ok) {
      return {
        id: "provider",
        name: "Model Provider Reachability",
        status: "fail",
        summary: `Active provider '${resolved.id}' secret is ${resolved.secretStatus}: ${secret.reason}`,
        remediation:
          resolved.secretStatus === "invalid_perms"
            ? "chmod 600 the provider secret file referenced by apiKeyRef."
            : "Set the missing environment variable or secret file referenced by apiKeyRef.",
      };
    }
  } else if (
    resolved.kind !== "mock" &&
    resolved.secretStatus !== "none" &&
    resolved.secretStatus !== "resolved"
  ) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "fail",
      summary: `Active provider '${resolved.id}' secret is ${resolved.secretStatus}.`,
      remediation: "Resolve the provider apiKeyRef before starting chat.",
    };
  }

  if (resolved.kind === "mock") {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "pass",
      summary: `Active provider '${resolved.id}' is the mock provider; live network probe skipped.`,
    };
  }

  if (offline) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "warn",
      summary: `Skipped live reachability probe for '${resolved.id}' because --offline/--skip-network was set.`,
      remediation: "Re-run vanta doctor without --offline to probe the active provider.",
    };
  }

  const result = await testProviderConnection({
    baseUrl: resolved.baseUrl,
    model: resolved.model,
    kind: resolved.kind,
    apiKey: resolved.apiKey,
    timeoutMs: resolved.timeoutMs ?? PROVIDER_TIMEOUT_MS,
    fetch: probes.fetch,
  });

  if (!result.ok) {
    return {
      id: "provider",
      name: "Model Provider Reachability",
      status: "fail",
      summary: `Active provider '${resolved.id}' is unreachable or returned an error: ${
        result.error ?? "provider test failed"
      }`,
      remediation:
        "Confirm the provider baseUrl is reachable, credentials resolve, and the endpoint accepts /models or chat completions.",
    };
  }

  return {
    id: "provider",
    name: "Model Provider Reachability",
    status: "pass",
    summary: `Active provider '${resolved.id}' reachable (${result.latencyMs}ms, model ${result.model}).`,
  };
}

function checkDocker(probes: DoctorProbes): DoctorCheckResult {
  const runCommand = probes.runCommand ?? defaultRunCommand;
  const result = runCommand(
    "docker",
    ["info", "--format", "{{.ServerVersion}}"],
    DOCKER_TIMEOUT_MS
  );
  const version = result.stdout.trim();
  if (result.ok && version) {
    return {
      id: "docker",
      name: "Docker Availability",
      status: "pass",
      summary: `Docker daemon reachable (server ${version}).`,
    };
  }
  return {
    id: "docker",
    name: "Docker Availability",
    status: "warn",
    summary:
      "Docker CLI or daemon is not reachable. Isolated Docker defender and container execution require Docker; local non-Docker use still works.",
    remediation:
      "Install Docker and ensure 'docker info' succeeds if you need isolated defender or container backends.",
  };
}

function listSqliteDatabases(dataDir: string): string[] {
  if (!fs.existsSync(dataDir)) return [];
  const found: string[] = [];
  const entries = fs.readdirSync(dataDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith("-wal") || lower.endsWith("-shm") || lower.endsWith("-journal")) {
      continue;
    }
    if (SQLITE_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
      found.push(path.join(dataDir, entry.name));
    }
  }
  return found.sort();
}

function checkSqliteIntegrity(dbPath: string): { ok: boolean; detail: string } {
  let db: Database.Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const rows = db.pragma("integrity_check") as Array<Record<string, unknown>>;
    const messages = rows
      .map((row) => String(row.integrity_check ?? Object.values(row)[0] ?? ""))
      .filter((value) => value.length > 0);
    if (messages.length === 1 && messages[0] === "ok") {
      return { ok: true, detail: "ok" };
    }
    return {
      ok: false,
      detail: messages.join("; ") || "integrity_check returned no result",
    };
  } catch (err: unknown) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : "database could not be opened",
    };
  } finally {
    db?.close();
  }
}

function checkSqlite(layout: HomeLayout): DoctorCheckResult {
  const databases = listSqliteDatabases(layout.dataDir);
  if (databases.length === 0) {
    return {
      id: "sqlite",
      name: "SQLite Database Integrity",
      status: "pass",
      summary: "No SQLite databases are present in the data directory yet.",
    };
  }

  const failures: string[] = [];
  for (const dbPath of databases) {
    const result = checkSqliteIntegrity(dbPath);
    if (!result.ok) {
      failures.push(`${path.basename(dbPath)}: ${result.detail}`);
    }
  }

  if (failures.length > 0) {
    return {
      id: "sqlite",
      name: "SQLite Database Integrity",
      status: "fail",
      summary: `SQLite integrity check failed: ${failures.join(" | ")}`,
      remediation:
        "Restore the affected database from backup or remove the corrupt file and restart the gateway to recreate it.",
    };
  }

  return {
    id: "sqlite",
    name: "SQLite Database Integrity",
    status: "pass",
    summary: `PRAGMA integrity_check passed for ${databases.length} database${
      databases.length === 1 ? "" : "s"
    }.`,
  };
}

function checkAudit(layout: HomeLayout): DoctorCheckResult {
  try {
    const audit = verifyAuditDb(layout.auditDbPath);
    if (!audit.present) {
      return {
        id: "audit",
        name: "Audit Hash Chain",
        status: "pass",
        summary: "Audit hash chain verified (0 entries).",
      };
    }
    if (!audit.ok) {
      return {
        id: "audit",
        name: "Audit Hash Chain",
        status: "fail",
        summary: `Audit hash chain verification failed${
          audit.brokenAt ? ` at sequence ${audit.brokenAt}` : ""
        }.`,
        remediation:
          "Treat the audit database as tampered. Restore from a known-good copy; do not continue with a broken chain.",
      };
    }
    return {
      id: "audit",
      name: "Audit Hash Chain",
      status: "pass",
      summary: `Audit hash chain verified (${audit.count} ${
        audit.count === 1 ? "entry" : "entries"
      }).`,
    };
  } catch (err: unknown) {
    return {
      id: "audit",
      name: "Audit Hash Chain",
      status: "fail",
      summary: `Audit hash chain could not be verified: ${
        err instanceof Error ? err.message : String(err)
      }`,
      remediation:
        "Repair or restore the audit database, then re-run vanta doctor.",
    };
  }
}

function checkGateway(gateway: DoctorGateway, probe: GatewayProbe): DoctorCheckResult {
  const base = { id: "gateway", name: "Gateway Reachability" };
  const origin = gatewayOrigin(gateway.host, gateway.port);
  if (probe === "vanta") {
    return {
      ...base,
      status: "pass",
      summary: `The gateway answers at ${origin}${
        gateway.pid === null ? ", but this home did not start it" : ` (PID ${gateway.pid})`
      }.`,
    };
  }
  if (gateway.pid !== null) {
    return {
      ...base,
      status: "fail",
      summary: `The gateway process (PID ${gateway.pid}) is running but does not answer at ${origin}.`,
      remediation:
        gateway.recordedPort !== null && gateway.recordedPort !== gateway.port
          ? "Run 'vanta doctor' without --port to check the port it was started on."
          : "Run 'vanta stop', then 'vanta console'. If it fails again, read gateway.log in the home directory.",
    };
  }
  return {
    ...base,
    status: "warn",
    summary: `The gateway is not running at ${origin}.`,
    remediation: "Run 'vanta console' to start it and open the console, or 'vanta start'.",
  };
}

function portInUse(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const { hostname } = new URL(gatewayOrigin(host, port));
    const socket = net.connect({ host: hostname.replace(/^\[|\]$/g, ""), port });
    const settle = (inUse: boolean): void => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(1_500, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

async function checkPort(
  gateway: DoctorGateway,
  probe: GatewayProbe
): Promise<DoctorCheckResult> {
  const base = { id: "port", name: "Gateway Port" };
  const { host, port, pid, recordedPort } = gateway;
  const described =
    port === DEFAULT_PORT ? `${port} (the default)` : `${port} (the default is ${DEFAULT_PORT})`;
  if (pid !== null && recordedPort !== null && recordedPort !== port) {
    return {
      ...base,
      status: "fail",
      summary: `Port mismatch: this home's gateway was started on port ${recordedPort}, not ${port}.`,
      remediation: `Use --port ${recordedPort}, or move the gateway: vanta stop && vanta start --port ${port}`,
    };
  }
  if (probe === "vanta") {
    return { ...base, status: "pass", summary: `The gateway uses port ${described}.` };
  }
  if (probe === "other" || (await portInUse(host, port))) {
    return {
      ...base,
      status: "fail",
      summary: `Port ${described} is in use, but not by a working Vanta Prime gateway.`,
      remediation: `Stop the program that uses it, or choose another port: vanta console --port ${
        port === DEFAULT_PORT ? DEFAULT_PORT + 1 : DEFAULT_PORT
      }`,
    };
  }
  return { ...base, status: "pass", summary: `Port ${described} is free for the gateway.` };
}

async function checkConsole(
  gateway: DoctorGateway,
  probe: GatewayProbe,
  env: NodeJS.ProcessEnv
): Promise<DoctorCheckResult> {
  const base = { id: "ui", name: "Operator Console" };
  const build = "Run 'pnpm --filter @vanta-prime/ui build' in the repository.";
  if (probe === "vanta") {
    const url = `${gatewayOrigin(gateway.host, gateway.port)}/`;
    const page = await fetchConsoleStatus(gateway.host, gateway.port).catch(() => null);
    if (page?.available) {
      return { ...base, status: "pass", summary: `The gateway serves the console at ${url}` };
    }
    return {
      ...base,
      status: "fail",
      summary: `The gateway does not serve the console at ${url} (${
        page ? `HTTP ${page.status}` : "no answer"
      }).`,
      remediation:
        page?.status === 503
          ? `${build} The gateway does not need a restart.`
          : "Run 'pnpm build' in the repository, then 'vanta stop' and 'vanta console'.",
    };
  }
  // The same lookup the gateway uses when it starts.
  const distDir = path.resolve(
    env.VANTA_UI_DIST_DIR?.trim() || path.join(repoRoot(), "packages/ui/dist")
  );
  const indexPath = path.join(distDir, "index.html");
  return fs.existsSync(indexPath)
    ? { ...base, status: "pass", summary: `The console is built (${indexPath}).` }
    : {
        ...base,
        status: "fail",
        summary: `The console is not built: ${indexPath} is missing.`,
        remediation: env.VANTA_UI_DIST_DIR?.trim()
          ? `${build} Then point VANTA_UI_DIST_DIR at the build output, or unset it.`
          : build,
      };
}


const GUARD_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export async function checkGuard(
  env: NodeJS.ProcessEnv,
  offline: boolean,
  platform: NodeJS.Platform = process.platform
): Promise<DoctorCheckResult> {
  const base = { id: "guard", name: "Vanta Guard" };
  const rawUrl = env.VANTA_GUARD_URL?.trim() ?? "";
  const rawSocket = env.VANTA_GUARD_SOCKET?.trim() ?? "";
  if (!rawUrl && !rawSocket) {
    return { ...base, status: "pass", summary: "Not configured (optional)." };
  }
  if (rawSocket && !rawUrl) {
    if (platform === "win32") {
      return {
        ...base,
        status: "fail",
        summary: "VANTA_GUARD_SOCKET is only supported on Unix platforms.",
        remediation: "Set VANTA_GUARD_URL to http://127.0.0.1:18791 and set VANTA_GUARD_TOKEN.",
      };
    }
    return fs.existsSync(rawSocket)
      ? { ...base, status: "pass", summary: `Unix socket present at ${rawSocket}.` }
      : {
          ...base,
          status: "fail",
          summary: `Vanta Guard Unix socket not found at ${rawSocket}.`,
          remediation: "Start vanta-guard daemon or unset VANTA_GUARD_SOCKET.",
        };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ...base,
      status: "fail",
      summary: "VANTA_GUARD_URL is not a valid URL.",
      remediation: "Set VANTA_GUARD_URL to http://127.0.0.1:18791.",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ...base,
      status: "fail",
      summary: "VANTA_GUARD_URL must use http:// or https://.",
      remediation: "Set VANTA_GUARD_URL to http://127.0.0.1:18791.",
    };
  }
  if (!GUARD_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      ...base,
      status: "fail",
      summary: "VANTA_GUARD_URL must target a loopback address (127.0.0.1, localhost, or ::1).",
      remediation: "Bind vanta-guard to 127.0.0.1:18791 and point VANTA_GUARD_URL at loopback.",
    };
  }
  if (!env.VANTA_GUARD_TOKEN?.trim()) {
    return {
      ...base,
      status: "fail",
      summary: "VANTA_GUARD_TOKEN is missing while VANTA_GUARD_URL is set.",
      remediation: "Set VANTA_GUARD_TOKEN from the Vanta Guard token file.",
    };
  }
  const normalizedUrl = parsed.toString().replace(/\/+$/, "");
  if (offline) {
    return {
      ...base,
      status: "pass",
      summary: `Configured for ${normalizedUrl} (offline mode; health probe skipped).`,
    };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    timer.unref?.();
    try {
      const res = await globalThis.fetch(`${normalizedUrl}/healthz`, {
        method: "GET",
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          ...base,
          status: "fail",
          summary: `Vanta Guard at ${normalizedUrl}/healthz returned HTTP ${res.status}.`,
          remediation: "Check that vanta-guard daemon is running and healthy.",
        };
      }
      const data = (await res.json()) as { halted?: boolean; protocol?: string };
      return {
        ...base,
        status: data.halted ? "warn" : "pass",
        summary: data.halted
          ? `Reachable at ${normalizedUrl} (HALTED — approvals will abort tasks).`
          : `Reachable at ${normalizedUrl} (${data.protocol ?? "vanta.guard/v1"}).`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return {
      ...base,
      status: "fail",
      summary: `Vanta Guard at ${normalizedUrl} is unreachable (approvals will fail closed).`,
      remediation: "Start the vanta-guard daemon before running elevated tasks.",
    };
  }
}

export async function runDoctorChecks(
  options: RunDoctorChecksOptions
): Promise<DoctorReport> {
  const probes = options.probes ?? {};
  const gateway = options.gateway ?? {
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    pid: null,
    recordedPort: null,
  };
  const probe = await probeGateway(gateway.host, gateway.port);
  const checks: DoctorCheckResult[] = [
    checkRuntime(probes),
    checkPermissions(options.layout, options.platform),
    checkGateway(gateway, probe),
    await checkPort(gateway, probe),
    await checkConsole(gateway, probe, probes.env ?? process.env),
    await checkProvider(options.layout, Boolean(options.offline), probes),
    checkDocker(probes),
    checkSqlite(options.layout),
    checkAudit(options.layout),
    await checkGuard(probes.env ?? process.env, Boolean(options.offline), options.platform),
  ];
  return {
    ok: checks.every((check) => check.status !== "fail"),
    home: options.layout.home,
    checks,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = [`Vanta Prime doctor`, `Home: ${report.home}`, ""];
  for (const check of report.checks) {
    const label = check.status.toUpperCase().padEnd(4, " ");
    lines.push(`${label}  ${check.name}: ${check.summary}`);
    if (check.remediation && check.status !== "pass") {
      lines.push(`      Remediation: ${check.remediation}`);
    }
  }
  const passed = report.checks.filter((check) => check.status === "pass").length;
  const warned = report.checks.filter((check) => check.status === "warn").length;
  const failed = report.checks.filter((check) => check.status === "fail").length;
  lines.push("");
  lines.push(`Summary: ${passed} passed, ${warned} warning${warned === 1 ? "" : "s"}, ${failed} failed`);
  return lines.join("\n");
}
