import { spawnSync } from "node:child_process";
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

export type TerminateSpec =
  | { kind: "signal"; signal: "SIGTERM" | "SIGKILL" }
  | { kind: "taskkill"; command: string; args: string[] };

export function buildTerminateSpec(
  pid: number,
  options: { force?: boolean; platform?: NodeJS.Platform } = {}
): TerminateSpec {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    return {
      kind: "taskkill",
      command: "taskkill",
      args: ["/PID", String(pid), "/T", "/F"],
    };
  }
  return { kind: "signal", signal: options.force ? "SIGKILL" : "SIGTERM" };
}

/**
 * Terminates a daemon process across POSIX and Windows.
 * On Windows, terminates the process tree with taskkill so detached child
 * gateway processes are not orphaned when the wrapper exits.
 */
export function terminateProcess(
  pid: number,
  options: { force?: boolean; platform?: NodeJS.Platform } = {}
): { ok: true; alreadyExited?: boolean } | { ok: false; message: string } {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, message: `Invalid PID: ${pid}` };
  }
  const spec = buildTerminateSpec(pid, options);
  if (spec.kind === "taskkill") {
    const res = spawnSync(spec.command, spec.args, {
      stdio: "ignore",
      windowsHide: true,
    });
    if (res.status === 0) return { ok: true };
    if (!isPidAlive(pid)) return { ok: true, alreadyExited: true };
    try {
      process.kill(pid);
      return { ok: true };
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return { ok: true, alreadyExited: true };
      return {
        ok: false,
        message: err instanceof Error ? err.message : `Failed to terminate PID ${pid}.`,
      };
    }
  }
  try {
    process.kill(pid, spec.signal);
    return { ok: true };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return { ok: true, alreadyExited: true };
    return {
      ok: false,
      message: err instanceof Error ? err.message : `Failed to signal PID ${pid}.`,
    };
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
