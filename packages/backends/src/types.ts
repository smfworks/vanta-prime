export type BackendKind = "local" | "docker" | "ssh";

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  /** Abort the running command when this signal fires. */
  signal?: AbortSignal;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ExecutionBackend {
  readonly kind: BackendKind;
  init(workspacePath: string): Promise<void>;
  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;
  readFile(relPath: string): Promise<string>;
  writeFile(relPath: string, content: string): Promise<void>;
  teardown(): Promise<void>;
  /** True when the backend process or container is still alive. */
  isRunning?(): Promise<boolean>;
  /** True when teardown left no live process or container behind. */
  verifyTerminated?(): Promise<boolean>;
}
