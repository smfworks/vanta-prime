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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-observe-"));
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
        reject(new Error("Unable to allocate a loopback port."));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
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

async function gatewayRpc(
  port: number,
  token: string,
  method: string,
  params: Record<string, unknown> = {}
): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("gateway connect failed")));
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 10_000);
      ws.addEventListener("message", (event) => {
        const msg = JSON.parse(String(event.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message ?? method));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
    });
  } finally {
    ws.close();
  }
}

describe("vanta observe", () => {
  it("lists timeline spans and cost summaries from a live gateway", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const port = await freePort();
    const started = runCli(["start", "--port", String(port)], home);
    expect(started.status, started.stderr + started.stdout).toBe(0);
    const token = fs.readFileSync(path.join(home, "gateway.token"), "utf8").trim();

    await gatewayRpc(port, token, "agents.create", {
      id: "ops",
      name: "Ops",
      description: "CLI observe agent.",
      systemPrompt: "Observe.",
    });
    await gatewayRpc(port, token, "agents.routes.set", {
      rules: [
        {
          id: "ops-default",
          priority: 1,
          match: { default: true },
          targetAgentId: "ops",
          enabled: true,
        },
      ],
    });
    await gatewayRpc(port, token, "agents.routes.resolve", {
      origin: "operator",
      topic: "status",
    });
    await gatewayRpc(port, token, "observability.usage.record", {
      runId: "cli-observe-run",
      agentId: "ops",
      provider: "local-chat",
      model: "cli-model",
      inputTokens: 30,
      outputTokens: 8,
    });

    const timeline = runCli(
      ["observe", "timeline", "--json", "--port", String(port)],
      home
    );
    expect(timeline.status, timeline.stderr + timeline.stdout).toBe(0);
    expect(timeline.stdout).toContain("agents.routes.resolve");

    const costs = runCli(
      [
        "observe",
        "costs",
        "--agent",
        "ops",
        "--since",
        "2020-01-01T00:00:00.000Z",
        "--json",
        "--port",
        String(port),
      ],
      home
    );
    expect(costs.status, costs.stderr + costs.stdout).toBe(0);
    expect(costs.stdout).toContain("cli-model");
    expect(costs.stdout).toContain('"inputTokens": 30');

    const stopped = runCli(["stop"], home);
    expect(stopped.status, stopped.stderr + stopped.stdout).toBe(0);
  }, 30_000);
});
