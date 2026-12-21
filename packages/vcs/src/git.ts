import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { VcsError } from "./types.js";

const execFileAsync = promisify(execFile);

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "echo",
  LC_ALL: "C",
};

export interface GitResult {
  stdout: string;
  stderr: string;
}

export async function git(
  cwd: string,
  args: readonly string[],
  timeoutMs = 30_000
): Promise<GitResult> {
  try {
    const result = await execFileAsync("git", ["-C", cwd, ...args], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: GIT_ENV,
    });
    return {
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  } catch (err: unknown) {
    const failure = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    const stderr =
      typeof failure.stderr === "string"
        ? failure.stderr
        : failure.stderr?.toString() ?? "";
    const stdout =
      typeof failure.stdout === "string"
        ? failure.stdout
        : failure.stdout?.toString() ?? "";
    throw new VcsError(
      "GIT_FAILED",
      (stderr || stdout || failure.message || "git command failed").trim()
    );
  }
}

export async function gitOk(cwd: string, args: readonly string[]): Promise<boolean> {
  try {
    await git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

export async function assertGitRepo(cwd: string): Promise<void> {
  const inside = await gitOk(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside) {
    throw new VcsError("NOT_A_GIT_REPO", "The workspace is not a git repository.");
  }
}
