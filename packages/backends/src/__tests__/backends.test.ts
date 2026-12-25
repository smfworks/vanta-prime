import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectConfig } from "ssh2";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import {
  DockerBackend,
  DockerBackendError,
  LocalBackend,
  SshBackend,
  SubagentManager,
  buildDockerRunArgs,
  resolveDockerIsolation,
  type DockerClientHandle,
  type DockerCommandRunner,
  type DockerContainerSpec,
  type SshBackendOptions,
  type SshClientLike,
  type SshExecStream,
  type SshSftpLike,
  type SshSftpStatsLike,
} from "../index.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-backends-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("LocalBackend", () => {
  it("executes shell commands confined to the workspace", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    const res = await backend.exec("echo hello");
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe("hello");

    await backend.writeFile("src/note.txt", "confined write");
    expect(await backend.readFile("src/note.txt")).toBe("confined write");
  });

  it("strips host environment variables except PATH and explicit opts.env", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    process.env.VP_TEST_SECRET = "should-not-leak";
    try {
      const inherited = await backend.exec(
        'node -e "process.stdout.write(process.env.VP_TEST_SECRET || String())"'
      );
      expect(inherited.stdout).toBe("");

      const explicit = await backend.exec(
        'node -e "process.stdout.write(process.env.FOO || String())"',
        { env: { FOO: "bar" } }
      );
      expect(explicit.stdout).toBe("bar");
    } finally {
      delete process.env.VP_TEST_SECRET;
    }
  });

  it("blocks path traversal and symlink escapes", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vp-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
      fs.symlinkSync(outside, path.join(dir, "link"));

      await expect(backend.readFile("../secret.txt")).rejects.toThrow(/escape/);
      await expect(backend.readFile("link/secret.txt")).rejects.toThrow(/escape/);
      const cwdRes = await backend.exec("pwd", { cwd: "../" }).catch((e: Error) => e);
      // ../ resolves to the parent of the workspace, which must be rejected
      expect(cwdRes instanceof Error || cwdRes.exitCode !== 0).toBeTruthy();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("blocks writes through dangling symlinks that point outside the workspace", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vp-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
      fs.symlinkSync(path.join(outside, "created.txt"), path.join(dir, "dangling-file"));
      fs.symlinkSync(path.join(outside, "created-dir"), path.join(dir, "dangling-dir"));
      fs.mkdirSync(path.join(outside, "nested"));

      await expect(backend.writeFile("dangling-file", "payload")).rejects.toThrow(/escape/);
      await expect(backend.writeFile("dangling-dir/file.txt", "payload")).rejects.toThrow(/escape/);
      expect(fs.existsSync(path.join(outside, "created.txt"))).toBe(false);
      expect(fs.existsSync(path.join(outside, "created-dir"))).toBe(false);
      await expect(backend.readFile("dangling-file")).rejects.toThrow(/escape/);

      fs.symlinkSync(path.join(outside, "nested"), path.join(dir, "dir-link"));
      await expect(backend.writeFile("dir-link/../escaped.txt", "payload")).rejects.toThrow(/escape/);
      expect(fs.existsSync(path.join(outside, "escaped.txt"))).toBe(false);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("deletes a single regular file and refuses directories, symlinks, and escapes", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    await backend.writeFile("notes.txt", "delete me");
    await backend.deleteFile("notes.txt");
    expect(fs.existsSync(path.join(dir, "notes.txt"))).toBe(false);
    await expect(backend.deleteFile("notes.txt")).rejects.toThrow(/not found/i);

    fs.mkdirSync(path.join(dir, "folder"));
    await expect(backend.deleteFile("folder")).rejects.toThrow(/single regular file/i);
    expect(fs.existsSync(path.join(dir, "folder"))).toBe(true);

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vp-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
      fs.writeFileSync(path.join(dir, "inside.txt"), "inside");
      fs.symlinkSync(path.join(dir, "inside.txt"), path.join(dir, "inside-link"));
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "outside-link"));
      fs.symlinkSync(outside, path.join(dir, "outside-dir"));

      await expect(backend.deleteFile("inside-link")).rejects.toThrow(/symlink/i);
      await expect(backend.deleteFile("outside-link")).rejects.toThrow(/escape/i);
      await expect(backend.deleteFile("outside-dir/secret.txt")).rejects.toThrow(/escape/i);
      await expect(backend.deleteFile("../outside-file.txt")).rejects.toThrow(/escape/i);
      expect(fs.existsSync(path.join(dir, "inside.txt"))).toBe(true);
      expect(fs.existsSync(path.join(outside, "secret.txt"))).toBe(true);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("does not follow a parent directory swapped for a symlink after lstat", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vp-outside-"));
    const targetDir = path.join(dir, "target");
    const movedDir = path.join(dir, "target-real");
    try {
      fs.mkdirSync(targetDir);
      fs.writeFileSync(path.join(targetDir, "item.txt"), "inside");
      fs.writeFileSync(path.join(outside, "item.txt"), "outside");

      const originalLstat = fsp.lstat.bind(fsp);
      const spy = vi.spyOn(fsp, "lstat").mockImplementationOnce(async (...args) => {
        const stats = await originalLstat(...args);
        fs.renameSync(targetDir, movedDir);
        fs.symlinkSync(outside, targetDir);
        return stats;
      });
      try {
        await expect(backend.deleteFile("target/item.txt")).rejects.toThrow(/changed/i);
        expect(fs.existsSync(path.join(outside, "item.txt"))).toBe(true);
        expect(fs.existsSync(path.join(movedDir, "item.txt"))).toBe(true);
      } finally {
        spy.mockRestore();
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reports non-zero exit codes", async () => {
    const backend = new LocalBackend();
    await backend.init(dir);
    const res = await backend.exec("sh -c 'exit 7'");
    expect(res.exitCode).toBe(7);
  });
});

describe("DockerBackend", () => {
  function fakeDocker() {
    const specs: DockerContainerSpec[] = [];
    const execCalls: Array<{ command: string; cwd: string }> = [];
    const lifecycle = { stop: 0, remove: 0 };
    const client: DockerClientHandle = {
      async createContainer(spec) {
        specs.push(spec);
        return {
          start: async () => undefined,
          exec: async (command, opts) => {
            execCalls.push({ command, cwd: opts.cwd });
            return {
              output: async () => ({
                exitCode: 0,
                stdout: "container-ok",
                stderr: "",
              }),
            };
          },
          stop: async () => {
            lifecycle.stop++;
          },
          remove: async () => {
            lifecycle.remove++;
          },
        };
      },
    };
    return { client, specs, execCalls, lifecycle };
  }

  it("creates a network-isolated, read-only, resource-capped container", async () => {
    const fake = fakeDocker();
    const backend = new DockerBackend({ client: fake.client });
    await backend.init(dir);

    expect(fake.specs).toHaveLength(1);
    const spec = fake.specs[0];
    expect(spec.networkMode).toBe("none");
    expect(spec.readOnlyRootfs).toBe(true);
    expect(spec.capDrop).toEqual(["ALL"]);
    expect(spec.memoryBytes).toBe(512 * 1024 * 1024);
    expect(spec.nanoCpus).toBe(1_000_000_000);
    expect(spec.binds).toEqual([`${dir}:/workspace:rw`]);
    expect(spec.workingDir).toBe("/workspace");

    const res = await backend.exec("ls", { cwd: "sub" });
    expect(res.stdout).toBe("container-ok");
    expect(fake.execCalls[0]).toEqual({ command: "ls", cwd: "/workspace/sub" });

    await expect(backend.exec("ls", { cwd: "../outside" })).rejects.toThrow(/escape/);

    await backend.teardown();
    expect(fake.lifecycle).toEqual({ stop: 1, remove: 1 });
    expect(backend.currentContainer).toBeUndefined();
  });

  it("times out a hung container exec without requiring a live Docker daemon", async () => {
    let killed = 0;
    const client: DockerClientHandle = {
      async createContainer() {
        return {
          start: async () => undefined,
          exec: async () => ({
            output: () => new Promise(() => undefined),
            kill: () => {
              killed += 1;
            },
          }),
          stop: async () => undefined,
          remove: async () => undefined,
        };
      },
    };
    const backend = new DockerBackend({ client });
    await backend.init(dir);
    const started = Date.now();
    const res = await backend.exec("sleep 30", { timeoutMs: 40 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(res.exitCode).toBe(124);
    expect(res.stderr).toMatch(/timed out/i);
    expect(killed).toBeGreaterThan(0);
    await backend.teardown();
  });

  it("aborts a hung container exec when the caller signal fires", async () => {
    let killed = 0;
    const client: DockerClientHandle = {
      async createContainer() {
        return {
          start: async () => undefined,
          exec: async () => ({
            output: () => new Promise(() => undefined),
            kill: () => {
              killed += 1;
            },
          }),
          stop: async () => undefined,
          remove: async () => undefined,
        };
      },
    };
    const backend = new DockerBackend({ client });
    await backend.init(dir);
    const controller = new AbortController();
    const pending = backend.exec("sleep 30", {
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    const res = await Promise.race([
      pending,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("docker exec did not abort")), 1000)
      ),
    ]);
    expect(res.exitCode).toBe(130);
    expect(res.stderr).toMatch(/aborted/i);
    expect(killed).toBeGreaterThan(0);
    await backend.teardown();
  });

  it("reads and writes files inside the bind-mounted workspace", async () => {
    const fake = fakeDocker();
    const backend = new DockerBackend({ client: fake.client });
    await backend.init(dir);
    await backend.writeFile("notes/a.txt", "hello container");
    expect(await backend.readFile("notes/a.txt")).toBe("hello container");
    await expect(backend.writeFile("../x.txt", "x")).rejects.toThrow(/escape/);
    await backend.teardown();
  });
});

class FakeSshStream implements SshExecStream {
  private dataCb?: (d: Buffer) => void;
  private closeCb?: (code: number | null) => void;
  private errorCb?: (e: Error) => void;
  stderr = {
    on: (_event: "data", cb: (d: Buffer) => void): unknown => {
      this.stderrCb = cb;
      return undefined;
    },
  };
  private stderrCb?: (d: Buffer) => void;
  on(event: "data" | "close" | "error", cb: unknown): unknown {
    if (event === "data") this.dataCb = cb as (d: Buffer) => void;
    if (event === "close") this.closeCb = cb as (code: number | null) => void;
    if (event === "error") this.errorCb = cb as (e: Error) => void;
    return undefined;
  }
  destroy(): void {
    this.closeCb?.(130);
  }
  emitData(text: string): void {
    this.dataCb?.(Buffer.from(text));
  }
  emitStderr(text: string): void {
    this.stderrCb?.(Buffer.from(text));
  }
  emitClose(code: number): void {
    this.closeCb?.(code);
  }
  emitError(err: Error): void {
    this.errorCb?.(err);
  }
}

class FakeSshStats implements SshSftpStatsLike {
  constructor(private readonly symlink: boolean) {}
  isSymbolicLink(): boolean {
    return this.symlink;
  }
  isDirectory(): boolean {
    return !this.symlink;
  }
}

class FakeSftp implements SshSftpLike {
  ended = false;
  constructor(private readonly client: FakeSshClient) {}
  lstat(
    target: string,
    cb: (err: Error | undefined, stats: SshSftpStatsLike) => void
  ): void {
    queueMicrotask(() => {
      const error = this.client.sftpErrors.get(target);
      if (error) {
        cb(Object.assign(new Error(error.message), { code: error.code }), undefined as never);
        return;
      }
      cb(
        undefined,
        new FakeSshStats(this.client.sftpLinks.has(target))
      );
    });
  }
  readlink(target: string, cb: (err: Error | undefined, link: string) => void): void {
    queueMicrotask(() => {
      const link = this.client.sftpLinks.get(target);
      if (link === undefined) {
        cb(Object.assign(new Error("Invalid argument"), { code: 22 }), "");
        return;
      }
      cb(undefined, link);
    });
  }
  end(): void {
    this.ended = true;
  }
}

class FakeSshClient implements SshClientLike {
  private handlers = new Map<string, (arg?: unknown) => void>();
  commands: string[] = [];
  connectedConfig?: ConnectConfig;
  ended = false;
  sftpLinks = new Map<string, string>();
  sftpErrors = new Map<string, { code: number; message: string }>();
  sftpOpened = false;
  sftpInstance?: FakeSftp;
  respond: (command: string) => { code: number; stdout?: string; stderr?: string } =
    () => ({ code: 0 });
  on(event: "ready", cb: () => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  on(event: "ready" | "error", cb: (() => void) | ((err: Error) => void)): unknown {
    this.handlers.set(event, cb as (arg?: unknown) => void);
    return this;
  }
  connect(config: ConnectConfig): void {
    this.connectedConfig = config;
    queueMicrotask(() => this.handlers.get("ready")?.());
  }
  sftp(cb: (err: Error | undefined, sftp: SshSftpLike) => void): void {
    this.sftpOpened = true;
    this.sftpInstance = new FakeSftp(this);
    queueMicrotask(() => cb(undefined, this.sftpInstance!));
  }
  exec(
    command: string,
    cb: (err: Error | undefined, stream: SshExecStream) => void
  ): void {
    this.commands.push(command);
    const spec = this.specFor(command);
    const stream = new FakeSshStream();
    queueMicrotask(() => {
      if (spec.stdout) stream.emitData(spec.stdout);
      if (spec.stderr) stream.emitStderr(spec.stderr);
      stream.emitClose(spec.code);
    });
    cb(undefined, stream);
  }
  private specFor(command: string): { code: number; stdout?: string; stderr?: string } {
    return this.respond(command);
  }
  end(): void {
    this.ended = true;
  }
}

describe("SshBackend", () => {
  function makeSsh() {
    const client = new FakeSshClient();
    const options: SshBackendOptions = { clientFactory: () => client };
    const backend = new SshBackend(
      { host: "example.internal", username: "agent" },
      options
    );
    return { client, backend };
  }

  it("connects, prepares the remote workspace and quotes cwd safely", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");
    expect(client.connectedConfig).toMatchObject({
      host: "example.internal",
      username: "agent",
    });
    expect(client.commands[0]).toBe("mkdir -p '/srv/vp/ws'");
    expect(client.commands).toHaveLength(1);
    expect(client.sftpOpened).toBe(true);

    client.respond = () => ({ code: 0, stdout: "ok" });
    const res = await backend.exec("echo hi", { cwd: "sub dir" });
    expect(res.exitCode).toBe(0);
    expect(client.commands.at(-1)).toBe("cd '/srv/vp/ws/sub dir' || exit 1; echo hi");
  });

  it("resolves a relative workspace path to an absolute path before confinement", async () => {
    const { client, backend } = makeSsh();
    client.respond = (command) =>
      command === "pwd -P" ? { code: 0, stdout: "/home/agent\n" } : { code: 0 };
    await backend.init("workspace");

    expect(client.commands[0]).toBe("pwd -P");
    expect(client.commands[1]).toBe("mkdir -p '/home/agent/workspace'");
    client.respond = () => ({ code: 0, stdout: "ok" });
    const res = await backend.exec("echo hi");
    expect(res.exitCode).toBe(0);
    expect(client.commands.at(-1)).toBe(
      "cd '/home/agent/workspace' || exit 1; echo hi"
    );
  });

  it("blocks remote path escapes and base64-encodes writes", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");

    client.respond = () => ({ code: 0, stdout: "remote-data" });
    expect(await backend.readFile("file.txt")).toBe("remote-data");
    expect(client.commands.at(-1)).toBe(
      "cd '/srv/vp/ws' || exit 1; cat '/srv/vp/ws/file.txt'"
    );

    await expect(backend.readFile("../../etc/passwd")).rejects.toThrow(/escape/);

    client.respond = () => ({ code: 0 });
    const content = "line1\nline2 with spaces\n";
    await backend.writeFile("out.txt", content);
    const writeCmd = client.commands.at(-1)!;
    expect(writeCmd).toContain(Buffer.from(content, "utf8").toString("base64"));
    expect(writeCmd).toContain("> '/srv/vp/ws/out.txt'");

    await backend.teardown();
    expect(client.ended).toBe(true);
    expect(client.sftpInstance?.ended).toBe(true);
  });

  it("blocks remote symlink escapes for reads and writes", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");

    client.sftpLinks.set("/srv/vp/ws/link", "/outside");
    client.respond = () => ({ code: 0, stdout: "outside-secret" });
    await expect(backend.readFile("link/secret.txt")).rejects.toThrow(/escape/);
    expect(client.commands.some((command) => command.includes("cat "))).toBe(false);

    client.sftpLinks.set("/srv/vp/ws/dangling-file", "/outside/created.txt");
    client.sftpLinks.set("/srv/vp/ws/dangling-dir", "/outside/created-dir");
    client.sftpLinks.set("/srv/vp/ws/dir-link", "/outside/dir");
    client.respond = () => ({ code: 0 });
    await expect(backend.writeFile("dangling-file", "payload")).rejects.toThrow(/escape/);
    await expect(backend.writeFile("dangling-dir/file.txt", "payload")).rejects.toThrow(
      /escape/
    );
    await expect(backend.writeFile("dir-link/../escaped.txt", "payload")).rejects.toThrow(
      /escape/
    );
    expect(client.commands.some((command) => command.includes("base64 -d"))).toBe(false);
  });

  it("blocks remote cwd symlink escapes and allows in-workspace symlinks", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");

    client.sftpLinks.set("/srv/vp/ws/link", "/outside");
    client.respond = () => ({ code: 0, stdout: "should-not-run" });
    await expect(backend.exec("pwd", { cwd: "link" })).rejects.toThrow(/escape/);
    expect(client.commands.some((command) => command.includes("pwd"))).toBe(false);

    client.sftpLinks.set("/srv/vp/ws/safe-link", "/srv/vp/ws/real.txt");
    client.respond = () => ({ code: 0, stdout: "safe-data" });
    expect(await backend.readFile("safe-link")).toBe("safe-data");
    expect(client.commands.at(-1)).toBe(
      "cd '/srv/vp/ws' || exit 1; cat '/srv/vp/ws/real.txt'"
    );
  });

  it("fails closed when remote path resolution fails", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");

    client.sftpErrors.set("/srv/vp/ws/file.txt", {
      code: 13,
      message: "Permission denied",
    });
    client.respond = () => ({ code: 0, stdout: "should-not-run" });
    await expect(backend.readFile("file.txt")).rejects.toThrow(
      /Remote path resolution failed/
    );
    expect(client.commands.some((command) => command.includes("cat "))).toBe(false);
  });

  it("allows a missing in-workspace target and blocks a missing outside target", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");

    client.sftpErrors.set("/srv/vp/ws/new.txt", {
      code: 2,
      message: "No such file or directory",
    });
    client.respond = () => ({ code: 0 });
    await backend.writeFile("new.txt", "payload");
    expect(client.commands.at(-1)).toContain("> '/srv/vp/ws/new.txt'");

    const commandCount = client.commands.length;
    client.sftpLinks.set("/srv/vp/ws/dangling-dir", "/outside/created-dir");
    client.sftpErrors.set("/outside/created-dir", {
      code: 2,
      message: "No such file or directory",
    });
    await expect(backend.writeFile("dangling-dir/file.txt", "payload")).rejects.toThrow(
      /escape/
    );
    expect(client.commands).toHaveLength(commandCount);
  });

  it("fails closed when remote symlink resolution loops", async () => {
    const { client, backend } = makeSsh();
    await backend.init("/srv/vp/ws");

    client.sftpLinks.set("/srv/vp/ws/loop-a", "/srv/vp/ws/loop-b");
    client.sftpLinks.set("/srv/vp/ws/loop-b", "/srv/vp/ws/loop-a");
    client.respond = () => ({ code: 0, stdout: "should-not-run" });
    await expect(backend.readFile("loop-a")).rejects.toThrow(
      /Remote path resolution failed.*too many levels/i
    );
    expect(client.commands.some((command) => command.includes("cat "))).toBe(false);
  });
});

describe("SubagentManager", () => {
  function manager(patch?: Parameters<typeof applySettingsPatch>[1], dockerClient?: DockerClientHandle) {
    let settings = loadDefaultSettings(dir);
    if (patch) settings = applySettingsPatch(settings, patch, dir);
    const policy = new PolicyEngine(settings);
    const mgr = new SubagentManager(dir, policy, {
      docker: dockerClient ? { client: dockerClient } : undefined,
    });
    return { mgr, policy };
  }

  it("refuses to spawn while subagents.spawn is OFF", async () => {
    const { mgr } = manager();
    const result = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "summarize logs",
      backendKind: "local",
      regulatoryMode: false,
    });
    expect(result.spawned).toBe(false);
    expect(result.blockedReason).toContain("subagents.spawn");
  });

  it("spawns an isolated local workspace and runs allowed shell commands", async () => {
    const { mgr } = manager({
      capabilities: {
        "subagents.spawn": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: true, approval: "allow" },
      },
    });
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "run a check",
      backendKind: "local",
      regulatoryMode: false,
    });
    expect(spawn.spawned).toBe(true);
    const run = spawn.run!;
    expect(run.workspacePath.startsWith(path.join(dir, "subagents"))).toBe(true);
    expect(fs.existsSync(run.workspacePath)).toBe(true);

    const res = await mgr.runShell(run.runId, "echo hi");
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe("hi");

    await mgr.teardown(run.runId);
    expect(mgr.listActive()).toEqual([]);
  });

  it("narrows capabilities to the parent snapshot and never escalates later", async () => {
    const { mgr, policy } = manager({
      capabilities: { "subagents.spawn": { enabled: true, approval: "allow" } },
    });
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "review",
      backendKind: "local",
      regulatoryMode: false,
    });
    expect(spawn.spawned).toBe(true);

    // Parent later enables shell; the already-spawned child must not gain it.
    policy.updateSettings(
      applySettingsPatch(
        policy.getSettings(),
        { capabilities: { "shell.localExec": { enabled: true, approval: "allow" } } },
        dir
      )
    );
    const res = await mgr.runShell(spawn.run!.runId, "echo hi");
    expect(res.exitCode).toBe(126);
    expect(res.stderr).toContain("CAPABILITY_NARROWED");
    await mgr.teardown(spawn.run!.runId);
  });

  it("requires an approval decision for ask-mode spawning", async () => {
    const { mgr } = manager({
      capabilities: { "subagents.spawn": { enabled: true } },
    });
    const noApproval = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "x",
      backendKind: "local",
      regulatoryMode: false,
    });
    expect(noApproval.spawned).toBe(false);

    const approved = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "x",
      backendKind: "local",
      regulatoryMode: false,
      approval: async () => true,
    });
    expect(approved.spawned).toBe(true);
    await mgr.teardown(approved.run!.runId);
  });

  it("gates Docker subagents on both spawn and backends.docker capabilities", async () => {
    const specs: DockerContainerSpec[] = [];
    const dockerClient: DockerClientHandle = {
      async createContainer(spec) {
        specs.push(spec);
        return {
          start: async () => undefined,
          exec: async () => ({
            output: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
          }),
          stop: async () => undefined,
          remove: async () => undefined,
        };
      },
    };
    const { mgr } = manager(
      {
        capabilities: {
          "subagents.spawn": { enabled: true, approval: "allow" },
          "backends.docker": { enabled: true, approval: "allow" },
        },
      },
      dockerClient
    );
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "isolated work",
      backendKind: "docker",
      regulatoryMode: false,
    });
    expect(spawn.spawned).toBe(true);
    expect(specs).toHaveLength(1);
    expect(specs[0].networkMode).toBe("none");
    expect(spawn.run!.backend.kind).toBe("docker");
    await mgr.teardown(spawn.run!.runId);
  });

  it("blocks Docker subagents when only subagents.spawn is enabled", async () => {
    const { mgr } = manager(
      {
        capabilities: { "subagents.spawn": { enabled: true, approval: "allow" } },
      },
      {
        createContainer: async () => {
          throw new Error("should not be called");
        },
      }
    );
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "isolated work",
      backendKind: "docker",
      regulatoryMode: false,
    });
    expect(spawn.spawned).toBe(false);
    expect(spawn.blockedReason).toContain("backends.docker");
  });
});

function fakeDockerRunner(options?: { failStart?: string }) {
  const calls: string[][] = [];
  let running = false;
  const runner: DockerCommandRunner = async (args) => {
    calls.push([...args]);
    if (args[0] === "run") {
      if (options?.failStart) {
        return { exitCode: 1, stdout: "", stderr: options.failStart };
      }
      running = true;
      return { exitCode: 0, stdout: "cid-hardened\n", stderr: "" };
    }
    if (args[0] === "inspect") {
      if (!running) {
        return { exitCode: 1, stdout: "", stderr: "No such container" };
      }
      return { exitCode: 0, stdout: "true\n", stderr: "" };
    }
    if (args[0] === "kill" || args[0] === "stop" || args[0] === "rm") {
      running = false;
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "exec") {
      return { exitCode: 0, stdout: "ok", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  return { runner, calls, isRunning: () => running };
}

describe("Hardened DockerBackend", () => {
  it("passes hardened isolation flags through the injectable runner", async () => {
    const fake = fakeDockerRunner();
    const backend = new DockerBackend({ runner: fake.runner, hardened: true });
    await backend.init(dir);

    const run = fake.calls.find((args) => args[0] === "run");
    expect(run).toBeTruthy();
    const joined = run!.join(" ");
    expect(joined).toContain("--network none");
    expect(run).toContain("--read-only");
    expect(joined).toContain("--cap-drop ALL");
    expect(joined).toContain(`-v ${dir}:/workspace:ro`);
    expect(joined).toContain("--user 65534:65534");
    expect(joined).toContain("--pids-limit 64");
    expect(joined).toContain("--security-opt no-new-privileges");

    expect(await backend.isRunning()).toBe(true);
    await backend.teardown();
    expect(fake.calls.some((args) => args[0] === "kill" || (args[0] === "rm" && args[1] === "-f"))).toBe(
      true
    );
    expect(await backend.verifyTerminated()).toBe(true);
    expect(fake.isRunning()).toBe(false);
  });

  it("builds docker run arguments for every isolation option", () => {
    const isolation = resolveDockerIsolation({
      hardened: true,
      memoryMb: 256,
      user: "1000:1000",
    });
    const args = buildDockerRunArgs(isolation, "/tmp/ws", "vanta-test");
    expect(args).toEqual(
      expect.arrayContaining([
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--user",
        "1000:1000",
        "--pids-limit",
        "64",
        "--security-opt",
        "no-new-privileges",
        "/tmp/ws:/workspace:ro",
      ])
    );
  });

  it("fails closed when Docker is unavailable and never starts a local fallback", async () => {
    const backend = new DockerBackend({
      runner: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "Cannot connect to the Docker daemon. Is the docker daemon running?",
      }),
    });
    await expect(backend.init(dir)).rejects.toBeInstanceOf(DockerBackendError);
    await expect(backend.init(dir)).rejects.toMatchObject({ code: "DOCKER_UNAVAILABLE" });
  });
});

describe("Subagent capability narrowing and kill switch", () => {
  function manager(
    patch?: Parameters<typeof applySettingsPatch>[1],
    extra?: ConstructorParameters<typeof SubagentManager>[2]
  ) {
    let settings = loadDefaultSettings(dir);
    if (patch) settings = applySettingsPatch(settings, patch, dir);
    const policy = new PolicyEngine(settings);
    const mgr = new SubagentManager(dir, policy, extra);
    return { mgr, policy };
  }

  it("intersects requested capabilities with the parent snapshot and audits CAPABILITY_NARROWED", async () => {
    const { mgr, policy } = manager({
      capabilities: {
        "subagents.spawn": { enabled: true, approval: "allow" },
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "review",
      backendKind: "local",
      regulatoryMode: false,
      capabilities: {
        "filesystem.readWorkspace": true,
        "filesystem.writeWorkspace": true,
        "shell.localExec": true,
      },
    });
    expect(spawn.spawned).toBe(true);
    expect(spawn.run!.allowedCapabilities).toEqual(["filesystem.readWorkspace"]);
    expect(spawn.run!.capabilitySnapshot["filesystem.writeWorkspace"]).toBe(false);
    expect(spawn.run!.capabilitySnapshot["shell.localExec"]).toBe(false);

    const events = policy.getAuditLog().tail(20);
    const narrowed = events.find((event) => event.code === "CAPABILITY_NARROWED");
    expect(narrowed).toBeTruthy();
    expect(narrowed?.evidenceSha256).toHaveLength(64);
    expect(narrowed?.reason).toContain("filesystem.readWorkspace");
    await mgr.teardown(spawn.run!.runId);
  });

  it("enforces the defender read-only capability subset", async () => {
    const fake = fakeDockerRunner();
    const { mgr } = manager(
      {
        capabilities: {
          "subagents.spawn": { enabled: true, approval: "allow" },
          "backends.docker": { enabled: true, approval: "allow" },
          "filesystem.readWorkspace": { enabled: true, approval: "allow" },
          "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
          "shell.localExec": { enabled: true, approval: "allow" },
          "network.outboundHttp": { enabled: true, approval: "allow" },
        },
      },
      {
        docker: { runner: fake.runner },
        runner: async (ctx) => {
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) {
              resolve();
              return;
            }
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            summary: "Read-only review complete.",
            findings: [
              {
                severity: "low",
                title: "Workspace readable",
                detail: "notes.txt is present",
                path: "notes.txt",
              },
            ],
          };
        },
      }
    );
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "inspect workspace",
      role: "defender",
      regulatoryMode: false,
      wait: false,
    });
    expect(spawn.spawned).toBe(true);
    expect(spawn.run!.role).toBe("defender");
    expect(spawn.run!.backend.kind).toBe("docker");
    expect(spawn.run!.allowedCapabilities).toEqual(["filesystem.readWorkspace"]);

    const shell = await mgr.runShell(spawn.run!.runId, "echo hi");
    expect(shell.exitCode).toBe(126);
    await mgr.kill(spawn.run!.runId, {
      sessionId: "s1",
      agentId: "operator",
      reason: "test cleanup",
    });
  });

  it("kills a running subagent, drops capabilities, and verifies termination", async () => {
    const fake = fakeDockerRunner();
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { mgr, policy } = manager(
      {
        capabilities: {
          "subagents.spawn": { enabled: true, approval: "allow" },
          "backends.docker": { enabled: true, approval: "allow" },
          "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        },
      },
      {
        docker: { runner: fake.runner },
        runner: async (ctx) => {
          await Promise.race([
            blocked,
            new Promise<void>((resolve) => {
              ctx.signal.addEventListener("abort", () => resolve(), { once: true });
            }),
          ]);
          return { summary: "stopped", findings: [] };
        },
      }
    );

    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "long review",
      role: "defender",
      regulatoryMode: false,
      wait: false,
    });
    expect(spawn.spawned).toBe(true);
    const id = spawn.run!.runId;
    expect(mgr.get(id)?.status).toBe("running");

    const killed = await mgr.kill(id, {
      sessionId: "s1",
      agentId: "operator",
      reason: "operator kill switch",
    });
    release?.();
    expect(killed.killed).toBe(true);
    expect(killed.terminationVerified).toBe(true);
    expect(killed.record?.status).toBe("killed");
    expect(mgr.get(id)?.capabilitySnapshot["filesystem.readWorkspace"]).toBe(false);
    expect(mgr.get(id)?.abortController.signal.aborted).toBe(true);

    const codes = policy.getAuditLog().tail(20).map((event) => event.code);
    expect(codes).toContain("SUBAGENT_KILLED");
    expect(codes).toContain("SUBAGENT_TERMINATION_VERIFIED");
  });

  it("fails closed when a Docker defender cannot start", async () => {
    const { mgr } = manager(
      {
        capabilities: {
          "subagents.spawn": { enabled: true, approval: "allow" },
          "backends.docker": { enabled: true, approval: "allow" },
        },
      },
      {
        docker: {
          runner: async () => ({
            exitCode: 1,
            stdout: "",
            stderr: "Cannot connect to the Docker daemon. Is the docker daemon running?",
          }),
        },
      }
    );
    const spawn = await mgr.spawn({
      agentId: "primary",
      sessionId: "s1",
      task: "inspect",
      role: "defender",
      regulatoryMode: false,
    });
    expect(spawn.spawned).toBe(false);
    expect(spawn.blockedReason).toMatch(/DOCKER_UNAVAILABLE/);
    expect(mgr.listActive()).toEqual([]);
  });
});
