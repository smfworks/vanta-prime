import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import Docker from "dockerode";
import { Client as SshClient, type ConnectConfig } from "ssh2";
import { resolveRealPath } from "@vanta-prime/policy";
import type { ExecOptions, ExecResult, ExecutionBackend } from "./types.js";

const execFileAsync = promisify(execFile);

/* ------------------------------------------------------------------ */
/* Path confinement helpers                                             */
/* ------------------------------------------------------------------ */

export function resolveWithin(root: string, relPath: string): string {
  const rootReal = resolveRealPath(path.resolve(root));
  const candidate = path.isAbsolute(relPath)
    ? relPath
    : `${rootReal}${path.sep}${relPath}`;
  const resolved = resolveRealPath(candidate);
  const rel = path.relative(rootReal, resolved);
  if (
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    throw new Error(`Path escape blocked: ${relPath}`);
  }
  return resolved;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function resolveLocalShell(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): { file: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform === "win32") {
    const comSpec = env.ComSpec || env.COMSPEC || "cmd.exe";
    return {
      file: comSpec,
      args: ["/d", "/s", "/c", `"${command}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: "/bin/sh", args: ["-c", command] };
}

export function buildLocalExecEnv(
  extra: Record<string, string> = {},
  platform: NodeJS.Platform = process.platform,
  hostEnv: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  if (platform === "win32") {
    const base: Record<string, string> = {
      PATH: hostEnv.PATH ?? hostEnv.Path ?? "",
    };
    for (const key of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "TEMP", "TMP"] as const) {
      const value = hostEnv[key];
      if (value) base[key] = value;
    }
    return { ...base, ...extra };
  }
  return {
    PATH: hostEnv.PATH ?? "/usr/bin:/bin",
    ...extra,
  };
}

/* ------------------------------------------------------------------ */
/* LocalBackend                                                         */
/* ------------------------------------------------------------------ */

/**
 * Direct child-process execution confined to the workspace directory, with a
 * stripped environment (PATH plus caller-supplied variables only).
 */
export class LocalBackend implements ExecutionBackend {
  readonly kind = "local" as const;
  private workspacePath = "";

  async init(workspacePath: string): Promise<void> {
    this.workspacePath = path.resolve(workspacePath);
    await fsp.mkdir(this.workspacePath, { recursive: true });
  }

  private resolveSafe(relPath: string): string {
    if (!this.workspacePath) throw new Error("LocalBackend not initialized");
    const resolved = resolveWithin(this.workspacePath, relPath);
    const rel = path.relative(resolveRealPath(path.resolve(this.workspacePath)), resolved);
    const first = rel.split(path.sep).filter(Boolean)[0];
    if (first === "snapshots" || first === "evidence") {
      throw new Error(`Access to protected control path '${relPath}' is blocked.`);
    }
    return resolved;
  }

  async exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    if (!this.workspacePath) throw new Error("LocalBackend not initialized");
    let cwd = this.workspacePath;
    if (opts.cwd) cwd = this.resolveSafe(opts.cwd);

    try {
      if (opts.signal?.aborted) {
        return { exitCode: 130, stdout: "", stderr: "Execution aborted" };
      }
      const shell = resolveLocalShell(command);
      const { stdout, stderr } = await execFileAsync(shell.file, shell.args, {
        cwd,
        timeout: opts.timeoutMs ?? 30_000,
        env: buildLocalExecEnv(opts.env),
        maxBuffer: 4 * 1024 * 1024,
        signal: opts.signal,
        windowsHide: true,
        windowsVerbatimArguments: shell.windowsVerbatimArguments,
      });
      return { exitCode: 0, stdout, stderr };
    } catch (err: unknown) {
      const e = err as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        message?: string;
        killed?: boolean;
        signal?: string;
        name?: string;
      };
      const aborted =
        opts.signal?.aborted ||
        e.name === "AbortError" ||
        (typeof e.code === "string" && e.code === "ABORT_ERR");
      const exitCode = aborted
        ? 130
        : e.killed && (e.signal === "SIGTERM" || process.platform === "win32")
          ? 124
          : typeof e.code === "number"
            ? e.code
            : 1;
      return {
        exitCode,
        stdout: e.stdout ?? "",
        stderr: aborted
          ? "Execution aborted"
          : (e.stderr ?? e.message ?? "Execution failed"),
      };
    }
  }

  async readFile(relPath: string): Promise<string> {
    return fsp.readFile(this.resolveSafe(relPath), "utf8");
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const target = this.resolveSafe(relPath);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, content, "utf8");
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    const target = this.resolveSafe(relPath);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
  }

  async deleteFile(relPath: string): Promise<void> {
    if (!this.workspacePath) throw new Error("LocalBackend not initialized");
    const workspaceReal = resolveRealPath(path.resolve(this.workspacePath));
    const candidate = path.resolve(this.workspacePath, relPath);
    const resolved = this.resolveSafe(relPath);

    let expected: fs.Stats;
    try {
      expected = await fsp.lstat(candidate);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`File not found: ${relPath}`);
      }
      throw err;
    }
    if (expected.isSymbolicLink()) {
      throw new Error(`Refusing to delete symlink '${relPath}'. Only a single regular file is supported.`);
    }
    if (!expected.isFile()) {
      throw new Error(`Refusing to delete non-file '${relPath}'. Only a single regular file is supported.`);
    }

    const parentDir = path.dirname(resolved);
    const baseName = path.basename(resolved);

    if (process.platform === "linux") {
      // On Linux, tie the final identity check and unlink to an open
      // parent-directory fd via /proc/self/fd so a concurrent parent swap
      // cannot redirect the unlink outside the workspace.
      let dirFd: number | undefined;
      try {
        try {
          dirFd = fs.openSync(
            parentDir,
            fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
          );
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ELOOP" || code === "ENOTDIR") {
            throw new Error(`Parent path changed during delete: ${relPath}`);
          }
          throw err;
        }
        const procDir = `/proc/self/fd/${dirFd}`;
        const openedDirReal = fs.realpathSync(procDir);
        if (
          openedDirReal !== workspaceReal &&
          !openedDirReal.startsWith(`${workspaceReal}${path.sep}`)
        ) {
          throw new Error(`Parent path moved outside the workspace during delete: ${relPath}`);
        }
        const procPath = path.join(procDir, baseName);
        const resolvedNow = fs.lstatSync(procPath);
        if (
          !resolvedNow.isFile() ||
          resolvedNow.dev !== expected.dev ||
          resolvedNow.ino !== expected.ino
        ) {
          throw new Error(`Path changed during delete: ${relPath}`);
        }
        const candidateNow = fs.lstatSync(candidate);
        if (
          !candidateNow.isFile() ||
          candidateNow.dev !== expected.dev ||
          candidateNow.ino !== expected.ino
        ) {
          throw new Error(`Path changed during delete: ${relPath}`);
        }
        fs.unlinkSync(procPath);
      } finally {
        if (dirFd !== undefined) fs.closeSync(dirFd);
      }
      return;
    }

    // On macOS and Windows (/proc/self/fd is Linux-only), synchronously verify
    // every parent segment is a non-symlink directory inside workspaceReal and
    // re-check file identity immediately before unlinking.
    const relParent = path.relative(workspaceReal, parentDir);
    if (
      relParent === ".." ||
      relParent.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relParent)
    ) {
      throw new Error(`Parent path moved outside the workspace during delete: ${relPath}`);
    }
    let current = workspaceReal;
    for (const seg of relParent.split(path.sep).filter(Boolean)) {
      current = path.join(current, seg);
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(`Parent path changed during delete: ${relPath}`);
      }
    }
    const parentReal = fs.realpathSync(parentDir);
    if (
      parentReal !== workspaceReal &&
      !parentReal.startsWith(`${workspaceReal}${path.sep}`)
    ) {
      throw new Error(`Parent path moved outside the workspace during delete: ${relPath}`);
    }
    const targetPath = path.join(parentReal, baseName);
    const resolvedNow = fs.lstatSync(targetPath);
    if (
      resolvedNow.isSymbolicLink() ||
      !resolvedNow.isFile() ||
      resolvedNow.dev !== expected.dev ||
      resolvedNow.ino !== expected.ino
    ) {
      throw new Error(`Path changed during delete: ${relPath}`);
    }
    const candidateNow = fs.lstatSync(candidate);
    if (
      candidateNow.isSymbolicLink() ||
      !candidateNow.isFile() ||
      candidateNow.dev !== expected.dev ||
      candidateNow.ino !== expected.ino
    ) {
      throw new Error(`Path changed during delete: ${relPath}`);
    }
    fs.unlinkSync(targetPath);
  }

  async teardown(): Promise<void> {
    // No persistent resources.
  }

  async isRunning(): Promise<boolean> {
    return false;
  }

  async verifyTerminated(): Promise<boolean> {
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* DockerBackend                                                        */
/* ------------------------------------------------------------------ */

export type DockerNetworkMode = "none" | "bridge";
export type DockerWorkspaceMode = "ro" | "rw";

export interface DockerCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Injectable `docker` CLI runner. Tests supply a fake; production shells out. */
export type DockerCommandRunner = (
  args: string[],
  opts?: { timeoutMs?: number }
) => Promise<DockerCommandResult>;

export class DockerBackendError extends Error {
  readonly code: "DOCKER_UNAVAILABLE" | "DOCKER_ISOLATION_FAILED";

  constructor(
    code: "DOCKER_UNAVAILABLE" | "DOCKER_ISOLATION_FAILED",
    message: string
  ) {
    super(message);
    this.name = "DockerBackendError";
    this.code = code;
  }
}

export interface DockerContainerSpec {
  image: string;
  cmd: string[];
  workingDir: string;
  binds: string[];
  networkMode: DockerNetworkMode;
  memoryBytes: number;
  nanoCpus: number;
  readOnlyRootfs: boolean;
  capDrop: string[];
  user?: string;
  pidsLimit?: number;
  securityOpt?: string[];
  tmpfs?: string[];
  name?: string;
}

export interface ResolvedDockerIsolation {
  image: string;
  networkMode: DockerNetworkMode;
  readOnlyRootfs: boolean;
  capDrop: string[];
  workspaceMode: DockerWorkspaceMode;
  user?: string;
  pidsLimit?: number;
  memoryMb: number;
  cpus: number;
  securityOpt: string[];
  tmpfs: string[];
  hardened: boolean;
}

export interface DockerExecHandle {
  output(): Promise<ExecResult>;
  /** Best-effort stop of a hung exec stream. */
  kill?(): void | Promise<void>;
}

export const DEFAULT_DOCKER_EXEC_TIMEOUT_MS = 60_000;

async function settleDockerExec(
  handle: DockerExecHandle,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<ExecResult> {
  if (signal?.aborted) {
    await Promise.resolve(handle.kill?.()).catch(() => undefined);
    return { exitCode: 130, stdout: "", stderr: "Execution aborted" };
  }

  return new Promise<ExecResult>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      void Promise.resolve(handle.kill?.())
        .catch(() => undefined)
        .finally(() => {
          finish({ exitCode: 130, stdout: "", stderr: "Execution aborted" });
        });
    };

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = (result: ExecResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    timer = setTimeout(() => {
      void Promise.resolve(handle.kill?.())
        .catch(() => undefined)
        .finally(() => {
          finish({ exitCode: 124, stdout: "", stderr: "Execution timed out" });
        });
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });

    handle.output().then(finish, (err: unknown) => {
      if (signal?.aborted) {
        finish({ exitCode: 130, stdout: "", stderr: "Execution aborted" });
        return;
      }
      fail(err);
    });
  });
}

export interface DockerContainerHandle {
  id?: string;
  start(): Promise<void>;
  exec(
    command: string,
    opts: { cwd: string; env?: Record<string, string> }
  ): Promise<DockerExecHandle>;
  stop(): Promise<void>;
  kill?(): Promise<void>;
  remove(): Promise<void>;
  inspect?(): Promise<{ exists: boolean; running: boolean }>;
}

export interface DockerClientHandle {
  createContainer(spec: DockerContainerSpec): Promise<DockerContainerHandle>;
}

class DockerodeClient implements DockerClientHandle {
  private readonly docker = new Docker();

  async createContainer(spec: DockerContainerSpec): Promise<DockerContainerHandle> {
    const container = await this.docker.createContainer({
      Image: spec.image,
      Cmd: spec.cmd,
      WorkingDir: spec.workingDir,
      name: spec.name,
      User: spec.user,
      HostConfig: {
        Binds: spec.binds,
        NetworkMode: spec.networkMode,
        Memory: spec.memoryBytes,
        NanoCpus: spec.nanoCpus,
        ReadonlyRootfs: spec.readOnlyRootfs,
        CapDrop: spec.capDrop,
        PidsLimit: spec.pidsLimit,
        SecurityOpt: spec.securityOpt,
        Tmpfs: spec.tmpfs
          ? Object.fromEntries(
              spec.tmpfs.map((entry) => {
                const [mount, options] = entry.split(":");
                return [mount, options ?? "rw"];
              })
            )
          : undefined,
      },
    });
    await container.start();

    return {
      id: container.id,
      start: async () => undefined,
      exec: async (command, opts) => {
        const exec = await container.exec({
          Cmd: ["/bin/sh", "-c", command],
          AttachStdout: true,
          AttachStderr: true,
          WorkingDir: opts.cwd,
          Env: opts.env
            ? Object.entries(opts.env).map(([k, v]) => `${k}=${v}`)
            : undefined,
        });

        let stream: { destroy?: () => void } | undefined;
        let killed = false;
        const run = async (): Promise<ExecResult> => {
          if (killed) {
            return { exitCode: 130, stdout: "", stderr: "Execution aborted" };
          }
          const started = await exec.start({ hijack: true, stdin: false });
          stream = started as { destroy?: () => void };
          const stdoutChunks: Buffer[] = [];
          const stderrChunks: Buffer[] = [];
          await new Promise<void>((resolve, reject) => {
            const out = { write: (chunk: Buffer) => stdoutChunks.push(Buffer.from(chunk)) };
            const errSink = { write: (chunk: Buffer) => stderrChunks.push(Buffer.from(chunk)) };
            this.docker.modem.demuxStream(
              started,
              out as unknown as NodeJS.WritableStream,
              errSink as unknown as NodeJS.WritableStream
            );
            started.on("end", () => resolve());
            started.on("error", reject);
          });
          if (killed) {
            return { exitCode: 130, stdout: "", stderr: "Execution aborted" };
          }
          const inspect = await exec.inspect();
          return {
            exitCode: inspect.ExitCode ?? 0,
            stdout: Buffer.concat(stdoutChunks).toString("utf8"),
            stderr: Buffer.concat(stderrChunks).toString("utf8"),
          };
        };

        return {
          output: run,
          kill: () => {
            killed = true;
            try {
              stream?.destroy?.();
            } catch {
              // stream may already be closed
            }
          },
        };
      },
      stop: async () => {
        await container.stop().catch(() => undefined);
      },
      kill: async () => {
        await container.kill().catch(() => undefined);
      },
      remove: async () => {
        await container.remove({ force: true }).catch(() => undefined);
      },
      inspect: async () => {
        try {
          const info = await container.inspect();
          return { exists: true, running: Boolean(info.State?.Running) };
        } catch {
          return { exists: false, running: false };
        }
      },
    };
  }
}

export interface DockerBackendOptions {
  image?: string;
  networkMode?: DockerNetworkMode;
  memoryLimitMb?: number;
  /** Alias for `memoryLimitMb`. */
  memoryMb?: number;
  cpus?: number;
  client?: DockerClientHandle;
  /** When set, lifecycle uses the `docker` CLI instead of dockerode. */
  runner?: DockerCommandRunner;
  hardened?: boolean;
  readOnlyRootfs?: boolean;
  capDrop?: string[];
  workspaceMode?: DockerWorkspaceMode;
  user?: string;
  pidsLimit?: number;
  securityOpt?: string[];
  tmpfs?: string[];
}

export type DockerBackendConfig = DockerBackendOptions;

const DEFAULT_HARDENED_TMPFS = "/tmp:rw,noexec,nosuid,size=64m";
const DEFAULT_HARDENED_USER = "65534:65534";

export function resolveDockerIsolation(
  options: DockerBackendOptions = {}
): ResolvedDockerIsolation {
  const hardened = options.hardened === true;
  const readOnlyRootfs = options.readOnlyRootfs ?? true;
  const tmpfs =
    options.tmpfs ??
    (hardened && readOnlyRootfs ? [DEFAULT_HARDENED_TMPFS] : []);
  return {
    image: options.image ?? "node:22-alpine",
    networkMode: options.networkMode ?? "none",
    readOnlyRootfs,
    capDrop: options.capDrop ?? ["ALL"],
    workspaceMode: options.workspaceMode ?? (hardened ? "ro" : "rw"),
    user: options.user ?? (hardened ? DEFAULT_HARDENED_USER : undefined),
    pidsLimit: options.pidsLimit ?? (hardened ? 64 : undefined),
    memoryMb: options.memoryMb ?? options.memoryLimitMb ?? 512,
    cpus: options.cpus ?? 1,
    securityOpt:
      options.securityOpt ?? (hardened ? ["no-new-privileges"] : []),
    tmpfs,
    hardened,
  };
}

export function buildDockerRunArgs(
  isolation: ResolvedDockerIsolation,
  workspacePath: string,
  containerName: string
): string[] {
  const args = [
    "run",
    "-d",
    "--name",
    containerName,
    "--network",
    isolation.networkMode,
    "--memory",
    `${isolation.memoryMb}m`,
    "--cpus",
    String(isolation.cpus),
  ];
  if (isolation.readOnlyRootfs) args.push("--read-only");
  for (const cap of isolation.capDrop) {
    args.push("--cap-drop", cap);
  }
  if (isolation.user) args.push("--user", isolation.user);
  if (isolation.pidsLimit !== undefined) {
    args.push("--pids-limit", String(isolation.pidsLimit));
  }
  for (const opt of isolation.securityOpt) {
    args.push("--security-opt", opt);
  }
  for (const mount of isolation.tmpfs) {
    args.push("--tmpfs", mount);
  }
  args.push(
    "-v",
    `${workspacePath}:/workspace:${isolation.workspaceMode}`,
    "-w",
    "/workspace",
    isolation.image,
    "sleep",
    "infinity"
  );
  return args;
}

export async function defaultDockerRunner(
  args: string[],
  opts: { timeoutMs?: number } = {}
): Promise<DockerCommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync("docker", args, {
      timeout: opts.timeoutMs ?? 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { exitCode: 0, stdout, stderr };
  } catch (err: unknown) {
    const e = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    if (e.code === "ENOENT") {
      throw new DockerBackendError(
        "DOCKER_UNAVAILABLE",
        "DOCKER_UNAVAILABLE: Docker CLI is not installed or not on PATH."
      );
    }
    return {
      exitCode: typeof e.code === "number" ? e.code : 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? e.message ?? "Docker command failed",
    };
  }
}

function classifyDockerFailure(detail: string): DockerBackendError {
  const text = detail.toLowerCase();
  if (
    text.includes("cannot connect") ||
    text.includes("is the docker daemon running") ||
    text.includes("no such file") ||
    text.includes("enoent") ||
    text.includes("connect enoent") ||
    text.includes("/var/run/docker.sock")
  ) {
    return new DockerBackendError(
      "DOCKER_UNAVAILABLE",
      `DOCKER_UNAVAILABLE: ${detail}`
    );
  }
  return new DockerBackendError(
    "DOCKER_ISOLATION_FAILED",
    `DOCKER_ISOLATION_FAILED: ${detail}`
  );
}

/**
 * Ephemeral container per task/subagent: bind-mounted workspace, --network=none
 * by default, read-only root filesystem, all capabilities dropped, 512MB and
 * 1 vCPU caps unless overridden.
 */
export class DockerBackend implements ExecutionBackend {
  readonly kind = "docker" as const;
  private readonly client?: DockerClientHandle;
  private readonly runner?: DockerCommandRunner;
  private readonly isolation: ResolvedDockerIsolation;
  private container?: DockerContainerHandle;
  private containerId?: string;
  private workspacePath = "";
  private tornDown = false;

  constructor(options: DockerBackendOptions = {}) {
    this.isolation = resolveDockerIsolation(options);
    if (options.runner) {
      this.runner = options.runner;
    } else if (options.client) {
      this.client = options.client;
    } else {
      this.client = new DockerodeClient();
    }
  }

  get currentContainer(): DockerContainerHandle | undefined {
    return this.container;
  }

  get id(): string | undefined {
    return this.containerId;
  }

  get isolationConfig(): ResolvedDockerIsolation {
    return this.isolation;
  }

  async init(workspacePath: string): Promise<void> {
    this.workspacePath = path.resolve(workspacePath);
    await fsp.mkdir(this.workspacePath, { recursive: true });
    this.tornDown = false;

    const spec: DockerContainerSpec = {
      image: this.isolation.image,
      cmd: ["sleep", "infinity"],
      workingDir: "/workspace",
      binds: [
        `${this.workspacePath}:/workspace:${this.isolation.workspaceMode}`,
      ],
      networkMode: this.isolation.networkMode,
      memoryBytes: this.isolation.memoryMb * 1024 * 1024,
      nanoCpus: Math.round(this.isolation.cpus * 1_000_000_000),
      readOnlyRootfs: this.isolation.readOnlyRootfs,
      capDrop: this.isolation.capDrop,
      user: this.isolation.user,
      pidsLimit: this.isolation.pidsLimit,
      securityOpt: this.isolation.securityOpt,
      tmpfs: this.isolation.tmpfs,
    };

    try {
      if (this.runner) {
        await this.initWithRunner(spec);
      } else {
        this.container = await this.client!.createContainer(spec);
        this.containerId = this.container.id;
      }
    } catch (err: unknown) {
      if (err instanceof DockerBackendError) throw err;
      const detail = err instanceof Error ? err.message : "Docker start failed";
      throw classifyDockerFailure(detail);
    }
  }

  private async initWithRunner(spec: DockerContainerSpec): Promise<void> {
    const runner = this.runner!;
    const name = `vanta-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
    spec.name = name;
    const args = buildDockerRunArgs(this.isolation, this.workspacePath, name);
    const started = await runner(args);
    if (started.exitCode !== 0) {
      throw classifyDockerFailure(
        started.stderr || started.stdout || "docker run failed"
      );
    }
    const containerId = started.stdout.trim() || name;
    this.containerId = containerId;
    this.container = {
      id: containerId,
      start: async () => undefined,
      exec: async (command, opts) => {
        const execArgs = ["exec", "-w", opts.cwd];
        if (opts.env) {
          for (const [key, value] of Object.entries(opts.env)) {
            execArgs.push("-e", `${key}=${value}`);
          }
        }
        execArgs.push(containerId, "/bin/sh", "-c", command);
        return {
          output: async () => {
            const result = await runner(execArgs);
            return {
              exitCode: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
            };
          },
        };
      },
      stop: async () => {
        await runner(["stop", containerId]);
      },
      kill: async () => {
        await runner(["kill", containerId]);
      },
      remove: async () => {
        await runner(["rm", "-f", containerId]);
      },
      inspect: async () => {
        const inspected = await runner([
          "inspect",
          "-f",
          "{{.State.Running}}",
          containerId,
        ]);
        if (inspected.exitCode !== 0) return { exists: false, running: false };
        return {
          exists: true,
          running: inspected.stdout.trim() === "true",
        };
      },
    };
  }

  async exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    if (!this.container) throw new Error("DockerBackend not initialized");
    let cwd = "/workspace";
    if (opts.cwd) {
      const base = "/workspace";
      const joined = path.posix.resolve(base, opts.cwd);
      if (joined !== base && !joined.startsWith(`${base}/`)) {
        throw new Error(`Path escape blocked: ${opts.cwd}`);
      }
      cwd = joined;
    }
    const timeoutMs =
      typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs)
        ? Math.max(1, Math.trunc(opts.timeoutMs))
        : DEFAULT_DOCKER_EXEC_TIMEOUT_MS;
    const handle = await this.container.exec(command, { cwd, env: opts.env });
    return settleDockerExec(handle, timeoutMs, opts.signal);
  }

  async readFile(relPath: string): Promise<string> {
    return fsp.readFile(resolveWithin(this.workspacePath, relPath), "utf8");
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    if (this.isolation.workspaceMode === "ro") {
      throw new Error("Workspace is mounted read-only.");
    }
    const target = resolveWithin(this.workspacePath, relPath);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, content, "utf8");
  }

  async teardown(): Promise<void> {
    const id = this.containerId;
    if (this.container) {
      await this.container.kill?.().catch(() => undefined);
      await this.container.stop().catch(() => undefined);
      await this.container.remove();
      this.container = undefined;
    } else if (this.runner && id) {
      await this.runner(["kill", id]).catch(() => undefined);
      await this.runner(["rm", "-f", id]);
    }
    this.tornDown = true;
  }

  async isRunning(): Promise<boolean> {
    if (!this.containerId && !this.container) return false;
    if (this.container?.inspect) {
      const info = await this.container.inspect();
      return info.exists && info.running;
    }
    if (this.runner && this.containerId) {
      const inspected = await this.runner([
        "inspect",
        "-f",
        "{{.State.Running}}",
        this.containerId,
      ]);
      if (inspected.exitCode !== 0) return false;
      return inspected.stdout.trim() === "true";
    }
    return Boolean(this.container) && !this.tornDown;
  }

  async verifyTerminated(): Promise<boolean> {
    if (!this.containerId && !this.container) return true;
    return !(await this.isRunning());
  }
}

/* ------------------------------------------------------------------ */
/* SshBackend                                                           */
/* ------------------------------------------------------------------ */

export interface SshExecStream {
  on(event: "data", cb: (data: Buffer) => void): unknown;
  on(event: "close", cb: (code: number | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  stderr: { on(event: "data", cb: (data: Buffer) => void): unknown };
  destroy?(): void;
}

export interface SshSftpStatsLike {
  isSymbolicLink(): boolean;
}

export interface SshSftpLike {
  lstat(
    path: string,
    cb: (err: Error | undefined, stats: SshSftpStatsLike) => void
  ): void;
  readlink(path: string, cb: (err: Error | undefined, target: string) => void): void;
  end?(): void;
}

export interface SshClientLike {
  on(event: "ready", cb: () => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  connect(config: ConnectConfig): void;
  sftp(cb: (err: Error | undefined, sftp: SshSftpLike) => void): void;
  exec(
    command: string,
    cb: (err: Error | undefined, stream: SshExecStream) => void
  ): void;
  end(): void;
}

export interface SshBackendOptions {
  clientFactory?: () => SshClientLike;
}

function isRemoteWithin(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  return root === "/" ? candidate.startsWith("/") : candidate.startsWith(`${root}/`);
}

export class SshBackend implements ExecutionBackend {
  readonly kind = "ssh" as const;
  private client?: SshClientLike;
  private sftp?: SshSftpLike;
  private remoteWorkspace = "";
  private remoteWorkspaceReal = "";
  private readonly maxSftpSymlinks = 40;

  constructor(
    private readonly config: ConnectConfig,
    options: SshBackendOptions = {}
  ) {
    if (options.clientFactory) {
      this.createClient = options.clientFactory;
    }
  }

  private createClient: () => SshClientLike = () =>
    new SshClient() as unknown as SshClientLike;

  private resolveRemote(relPath: string): string {
    const base = this.remoteWorkspaceReal || path.posix.normalize(this.remoteWorkspace);
    if (path.posix.isAbsolute(relPath)) return relPath;
    return `${base}/${relPath}`;
  }

  private openSftp(): Promise<SshSftpLike> {
    if (!this.client) throw new Error("SshBackend not initialized");
    return new Promise<SshSftpLike>((resolve, reject) => {
      this.client!.sftp((err, sftp) => {
        if (err) {
          reject(new Error(`Failed to open remote SFTP session: ${err.message}`));
          return;
        }
        this.sftp = sftp;
        resolve(sftp);
      });
    });
  }

  private sftpLstat(sftp: SshSftpLike, target: string): Promise<SshSftpStatsLike> {
    return new Promise<SshSftpStatsLike>((resolve, reject) => {
      sftp.lstat(target, (err, stats) => {
        if (err) reject(err);
        else resolve(stats);
      });
    });
  }

  private sftpReadlink(sftp: SshSftpLike, target: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      sftp.readlink(target, (err, link) => {
        if (err) reject(err);
        else resolve(link);
      });
    });
  }

  private static sftpNotFound(err: unknown): boolean {
    const code = (err as { code?: number | string } | null)?.code;
    return code === 2 || code === "ENOENT" || code === "ENOTDIR";
  }

  private resolutionError(label: string, err: unknown): Error {
    const detail = err instanceof Error ? err.message : String(err);
    return new Error(`Remote path resolution failed for ${label}: ${detail}`);
  }

  private async resolveRemotePath(target: string, label: string): Promise<string> {
    if (!this.sftp) throw new Error("SshBackend not initialized");
    if (!target.startsWith("/")) {
      throw this.resolutionError(label, "path must be absolute");
    }
    if (target.includes("\0")) {
      throw this.resolutionError(label, "path contains a null byte");
    }

    const sftp = this.sftp;
    const stack: string[] = [];
    const pending = target.split("/").filter((part) => part.length > 0);
    let symlinks = 0;

    while (pending.length > 0) {
      const part = pending.shift()!;
      if (part === "" || part === ".") continue;
      if (part === "..") {
        stack.pop();
        continue;
      }

      const candidate =
        stack.length === 0 ? `/${part}` : `/${stack.join("/")}/${part}`;
      let stats: SshSftpStatsLike;
      try {
        stats = await this.sftpLstat(sftp, candidate);
      } catch (err) {
        if (SshBackend.sftpNotFound(err)) {
          stack.push(part);
          for (const rest of pending) {
            if (rest === "" || rest === ".") continue;
            if (rest === "..") stack.pop();
            else stack.push(rest);
          }
          pending.length = 0;
          break;
        }
        throw this.resolutionError(label, err);
      }

      if (stats.isSymbolicLink()) {
        symlinks += 1;
        if (symlinks > this.maxSftpSymlinks) {
          throw this.resolutionError(label, "too many levels of symbolic links");
        }
        let linkTarget: string;
        try {
          linkTarget = await this.sftpReadlink(sftp, candidate);
        } catch (err) {
          throw this.resolutionError(label, err);
        }
        if (!linkTarget) {
          throw this.resolutionError(label, "empty symbolic link target");
        }
        if (linkTarget.startsWith("/")) stack.length = 0;
        const linkParts = linkTarget.split("/").filter((linkPart) => linkPart.length > 0);
        pending.unshift(...linkParts);
        continue;
      }

      stack.push(part);
    }

    return stack.length === 0 ? "/" : `/${stack.join("/")}`;
  }

  private runRemote(full: string, timeoutMs?: number): Promise<ExecResult> {
    if (!this.client) throw new Error("SshBackend not initialized");

    return new Promise<ExecResult>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      this.client!.exec(full, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        let stdout = "";
        let stderr = "";
        const finish = (code: number | null, extra = ""): void => {
          if (timer) clearTimeout(timer);
          resolve({
            exitCode: code ?? 0,
            stdout,
            stderr: stderr + extra,
          });
        };
        if (timeoutMs) {
          timer = setTimeout(() => {
            stream.destroy?.();
            finish(124, "timed out");
          }, timeoutMs);
          timer.unref?.();
        }
        stream.on("data", (d: Buffer) => {
          stdout += d.toString("utf8");
        });
        stream.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        stream.on("close", (code: number | null) => finish(code));
        stream.on("error", (streamErr: Error) => {
          if (timer) clearTimeout(timer);
          reject(streamErr);
        });
      });
    });
  }

  private async resolveRemoteReal(relPath: string): Promise<string> {
    if (!this.remoteWorkspaceReal) throw new Error("SshBackend not initialized");
    const lexical = this.resolveRemote(relPath);
    const resolved = await this.resolveRemotePath(lexical, relPath);
    if (!isRemoteWithin(this.remoteWorkspaceReal, resolved)) {
      throw new Error(`Path escape blocked: ${relPath}`);
    }
    return resolved;
  }

  async init(workspacePath: string): Promise<void> {
    this.remoteWorkspace = path.posix.normalize(workspacePath);
    this.remoteWorkspaceReal = "";
    this.client = this.createClient();

    const client = this.client!;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      client.on("ready", () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      client.on("error", (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
      client.connect(this.config);
    });

    await this.openSftp();
    if (!this.remoteWorkspace.startsWith("/")) {
      const cwd = await this.runRemote("pwd -P");
      const base = cwd.stdout.trim();
      if (cwd.exitCode !== 0 || !base.startsWith("/")) {
        throw new Error("Unable to resolve remote workspace path");
      }
      this.remoteWorkspace = path.posix.normalize(
        path.posix.join(base, this.remoteWorkspace)
      );
    }
    const mkdir = await this.runRemote(`mkdir -p ${shellQuote(this.remoteWorkspace)}`);
    if (mkdir.exitCode !== 0) {
      throw new Error(`Failed to prepare remote workspace: ${mkdir.stderr}`);
    }
    this.remoteWorkspaceReal = await this.resolveRemotePath(
      this.remoteWorkspace,
      workspacePath
    );
  }

  async exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    if (!this.remoteWorkspaceReal) throw new Error("SshBackend not initialized");
    const dir = opts.cwd
      ? await this.resolveRemoteReal(opts.cwd)
      : this.remoteWorkspaceReal;
    const full = `cd ${shellQuote(dir)} || exit 1; ${command}`;
    return this.runRemote(full, opts.timeoutMs);
  }

  async readFile(relPath: string): Promise<string> {
    const target = await this.resolveRemoteReal(relPath);
    const res = await this.runRemote(
      `cd ${shellQuote(this.remoteWorkspaceReal)} || exit 1; cat ${shellQuote(target)}`
    );
    if (res.exitCode !== 0) throw new Error(res.stderr || "Remote read failed");
    return res.stdout;
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const target = await this.resolveRemoteReal(relPath);
    const b64 = Buffer.from(content, "utf8").toString("base64");
    const res = await this.runRemote(
      `cd ${shellQuote(this.remoteWorkspaceReal)} || exit 1; printf %s ${shellQuote(b64)} | base64 -d > ${shellQuote(target)}`
    );
    if (res.exitCode !== 0) throw new Error(res.stderr || "Remote write failed");
  }

  async teardown(): Promise<void> {
    this.sftp?.end?.();
    this.sftp = undefined;
    this.client?.end();
    this.client = undefined;
    this.remoteWorkspaceReal = "";
  }

  async isRunning(): Promise<boolean> {
    return Boolean(this.client);
  }

  async verifyTerminated(): Promise<boolean> {
    return !this.client;
  }
}
