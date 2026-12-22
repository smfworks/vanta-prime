import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function readPidFile(pidPath: string): number | null {
  try {
    const raw = fs.readFileSync(pidPath, "utf8").trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function writePidFile(pidPath: string, pid: number): void {
  fs.writeFileSync(pidPath, `${pid}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(pidPath, 0o600);
  } catch {
    // best-effort
  }
}

export function removePidFile(pidPath: string): void {
  try {
    fs.unlinkSync(pidPath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

export interface GatewayEndpoint {
  pid: number;
  host: string;
  port: number;
}

/** Records the address, so later commands find a gateway on a custom port. */
export function writeEndpointFile(endpointPath: string, endpoint: GatewayEndpoint): void {
  fs.writeFileSync(endpointPath, `${JSON.stringify(endpoint)}\n`, { mode: 0o600 });
}

/** Ignores records left behind by any process other than `pid`. */
export function readEndpointFile(endpointPath: string, pid: number): GatewayEndpoint | null {
  try {
    const value = JSON.parse(fs.readFileSync(endpointPath, "utf8")) as Partial<GatewayEndpoint>;
    return value.pid === pid &&
      typeof value.host === "string" &&
      typeof value.port === "number" &&
      Number.isInteger(value.port)
      ? { pid, host: value.host, port: value.port }
      : null;
  } catch {
    return null;
  }
}

export function cliPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}

export function repoRoot(): string {
  return path.resolve(cliPackageRoot(), "../..");
}

export function resolveBuiltOrSource(distRel: string, srcRel: string): {
  command: string;
  args: string[];
} {
  const root = repoRoot();
  const distPath = path.join(root, distRel);
  if (fs.existsSync(distPath)) {
    return { command: process.execPath, args: [distPath] };
  }
  const srcPath = path.join(root, srcRel);
  if (fs.existsSync(srcPath)) {
    return {
      command: process.execPath,
      args: ["--import", "tsx", srcPath],
    };
  }
  throw new Error(
    `Unable to find ${distRel}. Run 'pnpm build' from the repository root.`
  );
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(50);
  }
  return !isPidAlive(pid);
}
