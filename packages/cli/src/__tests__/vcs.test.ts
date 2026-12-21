import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const cliSrc = path.join(repoRoot, "packages/cli/src/bin.ts");
const homes: string[] = [];

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-vcs-"));
  homes.push(home);
  return home;
}

function runCli(args: string[], home: string): CliResult {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cliSrc, "--home", home, ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        VANTA_HOME: home,
      },
      timeout: 30_000,
    }
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Unable to allocate a loopback port."));
        return;
      }
      const port = address.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    const pidPath = path.join(home, "gateway.pid");
    if (fs.existsSync(pidPath)) {
      const pid = Number(fs.readFileSync(pidPath, "utf8").trim());
      if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe("vanta vcs CLI", () => {
  it("lists worktrees through the gateway", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const settingsPath = path.join(home, "settings.json");
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
      capabilities: Record<string, { enabled: boolean; approval: string }>;
    };
    settings.capabilities["vcs.local"] = { enabled: true, approval: "allow" };
    fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);

    const port = await freePort();
    const started = runCli(["start", "--port", String(port)], home);
    expect(started.status, started.stderr + started.stdout).toBe(0);

    const listed = runCli(["vcs", "worktrees", "list", "--port", String(port), "--json"], home);
    expect(listed.status, listed.stderr + listed.stdout).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual({ worktrees: [] });

    expect(runCli(["stop"], home).status).toBe(0);
  }, 30_000);
});
