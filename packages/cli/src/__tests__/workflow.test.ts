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

const WORKFLOW = `apiVersion: vanta.workflows/v1
name: echo-pipeline
version: "1.0.0"
inputs:
  message:
    type: string
    required: true
capabilities: []
budget:
  profile: local
steps:
  - id: echo
    name: Echo message
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
outputs:
  values:
    text: "{{ steps.echo.outputs.text }}"
`;

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-wf-"));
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

describe("vanta workflow CLI", () => {
  it("lists, validates, runs, and reports workflow status through the gateway", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    fs.writeFileSync(path.join(home, "workspace", "echo.vanta.yaml"), WORKFLOW);
    const port = await freePort();
    const started = runCli(["start", "--port", String(port)], home);
    expect(started.status, started.stderr + started.stdout).toBe(0);

    const listed = runCli(["workflow", "list", "--port", String(port), "--json"], home);
    expect(listed.status, listed.stderr + listed.stdout).toBe(0);
    const discovered = JSON.parse(listed.stdout) as {
      workflows: Array<{ path: string; valid: boolean }>;
    };
    expect(discovered.workflows.some((item) => item.path === "echo.vanta.yaml" && item.valid)).toBe(
      true
    );

    const invalid = runCli(
      ["workflow", "validate", "echo.vanta.yaml", "--port", String(port), "--json"],
      home
    );
    expect(invalid.status).toBe(0);

    const missing = runCli(
      [
        "workflow",
        "run",
        "echo.vanta.yaml",
        "--port",
        String(port),
        "--json",
      ],
      home
    );
    expect(missing.status).not.toBe(0);

    const ran = runCli(
      [
        "workflow",
        "run",
        "echo.vanta.yaml",
        "--port",
        String(port),
        "--input",
        "message=hello",
        "--json",
      ],
      home
    );
    expect(ran.status, ran.stderr + ran.stdout).toBe(0);
    const run = JSON.parse(ran.stdout) as {
      runId: string;
      state: string;
      outputs: { text: string };
    };
    expect(run.state).toBe("completed");
    expect(run.outputs.text).toBe("hello");

    const status = runCli(
      ["workflow", "status", run.runId, "--port", String(port), "--json"],
      home
    );
    expect(status.status).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({ runId: run.runId, state: "completed" });

    const runs = runCli(["workflow", "runs", "--port", String(port), "--json"], home);
    expect(runs.status).toBe(0);
    expect((JSON.parse(runs.stdout) as { runs: unknown[] }).runs.length).toBeGreaterThan(0);

    expect(runCli(["stop"], home).status).toBe(0);
  }, 30_000);
});
