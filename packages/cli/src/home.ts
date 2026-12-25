import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 18789;
export const HOME_DIR_MODE = 0o700;
export const SECRET_FILE_MODE = 0o600;

export interface HomeLayout {
  home: string;
  tokenPath: string;
  pidPath: string;
  /** Where the running gateway listens, written next to its PID. */
  endpointPath: string;
  logPath: string;
  settingsPath: string;
  workspace: string;
  dataDir: string;
  auditDbPath: string;
  sourcesDbPath: string;
  snapshotsDir: string;
  pluginsDir: string;
}

export function expandHomePath(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || (process.platform === "win32" && input.startsWith("~\\"))) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function resolveHomeDir(explicit?: string): string {
  const raw =
    explicit?.trim() ||
    process.env.VANTA_HOME?.trim() ||
    path.join(os.homedir(), ".vanta-prime");
  return path.resolve(expandHomePath(raw));
}

export function layoutFor(home: string): HomeLayout {
  const resolved = path.resolve(home);
  const workspace = path.join(resolved, "workspace");
  const dataDir = path.join(resolved, "data");
  return {
    home: resolved,
    tokenPath: path.join(resolved, "gateway.token"),
    pidPath: path.join(resolved, "gateway.pid"),
    endpointPath: path.join(resolved, "gateway.endpoint.json"),
    logPath: path.join(resolved, "gateway.log"),
    settingsPath: path.join(resolved, "settings.json"),
    workspace,
    dataDir,
    auditDbPath: path.join(dataDir, "audit.sqlite"),
    sourcesDbPath: path.join(dataDir, "sources.sqlite"),
    snapshotsDir: path.join(workspace, "snapshots"),
    pluginsDir: path.join(resolved, "plugins"),
  };
}

export function posixMode(filePath: string): number | null {
  try {
    return fs.statSync(filePath).mode & 0o777;
  } catch {
    return null;
  }
}

export function ensureDir(dir: string, mode: number): void {
  fs.mkdirSync(dir, { recursive: true, mode });
  try {
    fs.chmodSync(dir, mode);
  } catch {
    // best-effort on filesystems without POSIX permissions
  }
}

export function writeSecretFile(filePath: string, contents: string): void {
  const dir = path.dirname(filePath);
  ensureDir(dir, HOME_DIR_MODE);
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  );
  fs.writeFileSync(temp, contents, { mode: SECRET_FILE_MODE, flag: "wx" });
  try {
    fs.chmodSync(temp, SECRET_FILE_MODE);
  } catch {
    // best-effort
  }
  fs.renameSync(temp, filePath);
  try {
    fs.chmodSync(filePath, SECRET_FILE_MODE);
  } catch {
    // best-effort
  }
}

export function readToken(tokenPath: string): string {
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  if (!token) {
    throw new Error(`Gateway token file is empty: ${tokenPath}`);
  }
  return token;
}

export function isInitialized(layout: HomeLayout): boolean {
  return (
    fs.existsSync(layout.home) &&
    fs.existsSync(layout.tokenPath) &&
    fs.existsSync(layout.workspace) &&
    fs.existsSync(layout.dataDir)
  );
}
