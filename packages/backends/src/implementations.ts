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
      const { stdout, stderr } = await execFileAsync("/bin/sh", ["-c", command], {
        cwd,
        timeout: opts.timeoutMs ?? 30_000,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          ...(opts.env ?? {}),
        },
        maxBuffer: 4 * 1024 * 1024,
        signal: opts.signal,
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
        : e.signal === "SIGTERM" && e.killed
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

    // Tie the final identity check and unlink to an open parent-directory fd.
    // A parent swapped for a symlink after the lstat above cannot redirect the
    // delete outside the workspace; every check is synchronous after the open.
    const parentDir = path.dirname(resolved);
    const baseName = path.basename(resolved);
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
  }

  async teardown(): Promise<void> {
    // No persistent resources.
  }
}

/* ------------------------------------------------------------------ */
/* DockerBackend                                                        */
/* ------------------------------------------------------------------ */

export interface DockerContainerSpec {
  image: string;
  cmd: string[];
  workingDir: string;
  binds: string[];
  networkMode: "none" | "bridge";
  memoryBytes: number;
  nanoCpus: number;
  readOnlyRootfs: boolean;
  capDrop: string[];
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
  start(): Promise<void>;
  exec(
    command: string,
    opts: { cwd: string; env?: Record<string, string> }
  ): Promise<DockerExecHandle>;
  stop(): Promise<void>;
  remove(): Promise<void>;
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
      HostConfig: {
        Binds: spec.binds,
        NetworkMode: spec.networkMode,
        Memory: spec.memoryBytes,
        NanoCpus: spec.nanoCpus,
        ReadonlyRootfs: spec.readOnlyRootfs,
        CapDrop: spec.capDrop,
      },
    });
    await container.start();

    return {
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
      remove: async () => {
        await container.remove({ force: true }).catch(() => undefined);
      },
    };
  }
}

export interface DockerBackendOptions {
  image?: string;
  networkMode?: "none" | "bridge";
  memoryLimitMb?: number;
  cpus?: number;
  client?: DockerClientHandle;
}

/**
 * Ephemeral container per task/subagent: bind-mounted workspace, --network=none
 * by default, read-only root filesystem, all capabilities dropped, 512MB and
 * 1 vCPU caps unless overridden.
 */
export class DockerBackend implements ExecutionBackend {
  readonly kind = "docker" as const;
  private readonly client: DockerClientHandle;
  private readonly image: string;
  private readonly networkMode: "none" | "bridge";
  private readonly memoryLimitMb: number;
  private readonly cpus: number;
  private container?: DockerContainerHandle;
  private workspacePath = "";

  constructor(options: DockerBackendOptions = {}) {
    this.client = options.client ?? new DockerodeClient();
    this.image = options.image ?? "node:22-alpine";
    this.networkMode = options.networkMode ?? "none";
    this.memoryLimitMb = options.memoryLimitMb ?? 512;
    this.cpus = options.cpus ?? 1;
  }

  get currentContainer(): DockerContainerHandle | undefined {
    return this.container;
  }

  async init(workspacePath: string): Promise<void> {
    this.workspacePath = path.resolve(workspacePath);
    await fsp.mkdir(this.workspacePath, { recursive: true });

    this.container = await this.client.createContainer({
      image: this.image,
      cmd: ["sleep", "infinity"],
      workingDir: "/workspace",
      binds: [`${this.workspacePath}:/workspace:rw`],
      networkMode: this.networkMode,
      memoryBytes: this.memoryLimitMb * 1024 * 1024,
      nanoCpus: Math.round(this.cpus * 1_000_000_000),
      readOnlyRootfs: true,
      capDrop: ["ALL"],
    });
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
    const target = resolveWithin(this.workspacePath, relPath);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, content, "utf8");
  }

  async teardown(): Promise<void> {
    if (this.container) {
      await this.container.stop();
      await this.container.remove();
      this.container = undefined;
    }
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
}
