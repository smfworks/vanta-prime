export type BackendKind = "local" | "docker" | "ssh";

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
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
}
