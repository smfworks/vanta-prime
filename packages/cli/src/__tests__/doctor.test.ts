import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGateway, type GatewayHandle } from "@vanta-prime/gateway";
import { AuditLog } from "@vanta-prime/policy";
import { layoutFor } from "../home.js";
import {
  formatDoctorReport,
  runDoctorChecks as runChecks,
  type CommandProbeResult,
  type DoctorCheckResult,
  type DoctorGateway,
  type DoctorProbes,
} from "../doctor.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const cliSrc = path.join(repoRoot, "packages/cli/src/bin.ts");
const homes: string[] = [];
const servers: net.Server[] = [];
const gateways: GatewayHandle[] = [];
/** Reserved per test, so nothing already using the default port matters. */
let port = 0;
let uiDist = "";

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}

function gatewayAt(overrides: Partial<DoctorGateway> = {}): DoctorGateway {
  return { host: "127.0.0.1", port, pid: null, recordedPort: null, ...overrides };
}

function runDoctorChecks(
  options: Parameters<typeof runChecks>[0]
): ReturnType<typeof runChecks> {
  return runChecks({ gateway: gatewayAt(), ...options });
}

beforeEach(async () => {
  port = await freePort();
  uiDist = fs.mkdtempSync(path.join(os.tmpdir(), "vp-doctor-ui-"));
  homes.push(uiDist);
  fs.writeFileSync(path.join(uiDist, "index.html"), "<!doctype html><head></head>console");
});

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-doctor-"));
  homes.push(home);
  return home;
}

function cliEnv(home: string, extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    VANTA_HOME: home,
    VANTA_UI_DIST_DIR: uiDist,
    VANTA_LLM_URL: "",
    VANTA_LLM_BASE_URL: "",
    VANTA_LLM_MODEL: "",
    VANTA_LLM_API_KEY: "",
    ...extraEnv,
  };
}

function runCli(args: string[], home: string, extraEnv: NodeJS.ProcessEnv = {}): CliResult {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cliSrc, "--home", home, "--port", String(port), ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: cliEnv(home, extraEnv),
      timeout: 30_000,
    }
  );
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function runCliAsync(
  args: string[],
  home: string,
  extraEnv: NodeJS.ProcessEnv = {}
): Promise<CliResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", cliSrc, "--home", home, "--port", String(port), ...args],
      {
        cwd: repoRoot,
        env: cliEnv(home, extraEnv),
      }
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("CLI timed out."));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function writeMockProvider(home: string): void {
  const settingsPath = path.join(home, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  settings.providers = {
    activeId: "mock-local",
    entries: [
      {
        id: "mock-local",
        label: "Mock local",
        kind: "mock",
        baseUrl: "",
        model: "mock-model",
      },
    ],
  };
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

function writeOpenAiProvider(home: string, baseUrl: string): void {
  const settingsPath = path.join(home, "settings.json");
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  settings.providers = {
    activeId: "loopback-stub",
    entries: [
      {
        id: "loopback-stub",
        label: "Loopback stub",
        kind: "openai-compatible",
        baseUrl,
        model: "stub-model",
        apiKeyRef: "none",
      },
    ],
  };
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

async function startModelsStub(
  handler?: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<string> {
  const server = http.createServer((req, res) => {
    if (handler) {
      handler(req, res);
      return;
    }
    if (req.url === "/v1/models" || req.url === "/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "stub-model" }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Stub server did not bind a TCP port.");
  }
  return `http://127.0.0.1:${address.port}/v1`;
}

function passingProbes(overrides: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    nodeVersion: () => "22.24.0",
    runCommand: (command: string): CommandProbeResult => {
      if (command === "pnpm") {
        return { ok: true, stdout: "10.33.4\n", stderr: "" };
      }
      if (command === "docker") {
        return { ok: true, stdout: "27.1.1\n", stderr: "" };
      }
      return { ok: false, stdout: "", stderr: "", error: `unexpected command ${command}` };
    },
    env: {
      VANTA_UI_DIST_DIR: uiDist,
      VANTA_LLM_URL: "",
      VANTA_LLM_BASE_URL: "",
      VANTA_LLM_MODEL: "",
      VANTA_LLM_API_KEY: "",
    },
    ...overrides,
  };
}

afterEach(async () => {
  for (const gateway of gateways.splice(0)) await gateway.close();
  for (const home of homes.splice(0)) {
    fs.rmSync(home, { recursive: true, force: true });
  }
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    )
  );
});

describe("vanta doctor diagnostics", () => {
  it("returns structured pass/warn/fail results from the injectable runner", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);

    const report = await runDoctorChecks({
      layout: layoutFor(home),
      probes: passingProbes(),
    });

    expect(report.ok).toBe(true);
    expect(report.checks.map((check) => check.id)).toEqual([
      "runtime",
      "permissions",
      "gateway",
      "port",
      "ui",
      "provider",
      "docker",
      "sqlite",
      "audit",
      "guard",
    ]);
    for (const check of report.checks) {
      expect(["pass", "warn", "fail"]).toContain(check.status);
      expect(check.name.length).toBeGreaterThan(0);
      expect(check.summary.length).toBeGreaterThan(0);
    }
    expect(report.checks.find((check) => check.id === "provider")?.summary).toMatch(/mock/i);
    expect(JSON.stringify(report)).not.toMatch(/[a-f0-9]{64}/);
  }, 15_000);

  it("fails runtime when Node.js is older than 22 and when pnpm is missing", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);

    const oldNode = await runDoctorChecks({
      layout: layoutFor(home),
      probes: passingProbes({ nodeVersion: () => "20.11.0" }),
    });
    expect(oldNode.ok).toBe(false);
    expect(oldNode.checks.find((check) => check.id === "runtime")?.status).toBe("fail");

    const missingPnpm = await runDoctorChecks({
      layout: layoutFor(home),
      probes: passingProbes({
        runCommand: (command) => {
          if (command === "pnpm") {
            return { ok: false, stdout: "", stderr: "not found", error: "spawn pnpm ENOENT" };
          }
          return { ok: true, stdout: "27.1.1\n", stderr: "" };
        },
      }),
    });
    expect(missingPnpm.checks.find((check) => check.id === "runtime")?.status).toBe("fail");
  }, 15_000);

  it("warns when Docker is unavailable and passes when the daemon probe succeeds", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);

    const missing = await runDoctorChecks({
      layout: layoutFor(home),
      probes: passingProbes({
        runCommand: (command) => {
          if (command === "pnpm") return { ok: true, stdout: "10.33.4\n", stderr: "" };
          return { ok: false, stdout: "", stderr: "Cannot connect", error: "spawn docker ENOENT" };
        },
      }),
    });
    expect(missing.ok).toBe(true);
    expect(missing.checks.find((check) => check.id === "docker")?.status).toBe("warn");

    const present = await runDoctorChecks({
      layout: layoutFor(home),
      probes: passingProbes(),
    });
    expect(present.checks.find((check) => check.id === "docker")?.status).toBe("pass");
  }, 15_000);

  it("passes an all-green doctor run in human and JSON modes with exit code 0", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);

    const human = runCli(["doctor"], home);
    expect(human.status, human.stderr + human.stdout).toBe(0);
    expect(human.stdout).toContain("PASS");
    expect(human.stdout).toMatch(/Node\.js/);
    expect(human.stdout).toMatch(/Audit Hash Chain/);
    expect(human.stdout).not.toMatch(/[a-f0-9]{64}/);

    const json = runCli(["doctor", "--json"], home);
    expect(json.status, json.stderr + json.stdout).toBe(0);
    const payload = JSON.parse(json.stdout) as {
      ok: boolean;
      checks: Array<{ id: string; name: string; status: string; summary: string }>;
    };
    expect(payload.ok).toBe(true);
    expect(payload.checks).toHaveLength(10);
    expect(payload.checks.every((check) => check.status !== "fail")).toBe(true);
    expect(payload.checks.map((check) => check.id)).toEqual([
      "runtime",
      "permissions",
      "gateway",
      "port",
      "ui",
      "provider",
      "docker",
      "sqlite",
      "audit",
      "guard",
    ]);
  }, 15_000);

  it.skipIf(process.platform === "win32")("fails with chmod 600 remediation when gateway.token is group-readable", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);
    fs.chmodSync(path.join(home, "gateway.token"), 0o644);

    const result = runCli(["doctor", "--json"], home);
    expect(result.status).toBe(1);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      checks: Array<{ id: string; status: string; summary: string; remediation?: string }>;
    };
    expect(payload.ok).toBe(false);
    const permissions = payload.checks.find((check) => check.id === "permissions");
    expect(permissions?.status).toBe("fail");
    expect(permissions?.summary).toMatch(/0644|group- or world-readable/i);
    expect(permissions?.remediation).toMatch(/chmod 600/);
    expect(result.stdout).not.toContain(fs.readFileSync(path.join(home, "gateway.token"), "utf8").trim());
  }, 15_000);

  it("fails the audit hash chain check after a tampered row", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);
    const auditPath = path.join(home, "data", "audit.sqlite");
    const audit = new AuditLog(auditPath);
    audit.append({
      sessionId: "test",
      agentId: "operator",
      toolName: "seed",
      hookId: "test",
      outcome: "allow",
      reason: "clean",
    });
    audit.close();

    const db = new Database(auditPath);
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
    db.close();

    const result = runCli(["doctor", "--json"], home);
    expect(result.status).toBe(1);
    const payload = JSON.parse(result.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    const auditCheck = payload.checks.find((check) => check.id === "audit");
    expect(auditCheck?.status).toBe("fail");
    expect(auditCheck?.summary).toMatch(/sequence 1|failed/i);
  }, 15_000);

  it("fails SQLite integrity when a data-directory database is corrupted", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);
    const corruptPath = path.join(home, "data", "vanta.db");
    fs.writeFileSync(corruptPath, "this is not a sqlite database\n", { mode: 0o600 });

    const result = runCli(["doctor", "--json"], home);
    expect(result.status).toBe(1);
    const payload = JSON.parse(result.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    const sqlite = payload.checks.find((check) => check.id === "sqlite");
    expect(sqlite?.status).toBe("fail");
    expect(sqlite?.summary).toMatch(/vanta\.db|integrity/i);
  }, 15_000);

  it("passes when the active provider is reachable on loopback and fails when it is not", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const baseUrl = await startModelsStub();
    writeOpenAiProvider(home, baseUrl);

    const reachable = await runCliAsync(["doctor", "--json"], home);
    expect(reachable.status, reachable.stderr + reachable.stdout).toBe(0);
    const reachablePayload = JSON.parse(reachable.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    expect(reachablePayload.checks.find((check) => check.id === "provider")?.status).toBe("pass");

    writeOpenAiProvider(home, "http://127.0.0.1:1/v1");
    const unreachable = await runCliAsync(["doctor", "--json"], home);
    expect(unreachable.status).toBe(1);
    const unreachablePayload = JSON.parse(unreachable.stdout) as {
      checks: Array<{ id: string; status: string }>;
    };
    expect(unreachablePayload.checks.find((check) => check.id === "provider")?.status).toBe("fail");
  }, 15_000);

  it("fails provider reachability on HTTP auth errors from a loopback stub", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const baseUrl = await startModelsStub((_req, res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
    });
    writeOpenAiProvider(home, baseUrl);

    const result = await runCliAsync(["doctor", "--json"], home);
    expect(result.status).toBe(1);
    const payload = JSON.parse(result.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    const provider = payload.checks.find((check) => check.id === "provider");
    expect(provider?.status).toBe("fail");
    expect(provider?.summary).toMatch(/401|unreachable|error/i);
  }, 15_000);

  it("reports Docker available vs unavailable through PATH probes", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeMockProvider(home);

    const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-docker-missing-"));
    homes.push(missingDir);
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(missingDir, "docker.cmd"), "@echo off\r\nexit /b 1\r\n");
    } else {
      fs.writeFileSync(path.join(missingDir, "docker"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    }
    const missing = runCli(["doctor", "--json"], home, {
      PATH: `${missingDir}${path.delimiter}${process.env.PATH ?? ""}`,
    });
    expect(missing.status, missing.stderr + missing.stdout).toBe(0);
    const missingPayload = JSON.parse(missing.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    expect(missingPayload.checks.find((check) => check.id === "docker")?.status).toBe("warn");
    expect(missingPayload.checks.find((check) => check.id === "docker")?.summary).toMatch(/Docker/i);

    const presentDir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-docker-present-"));
    homes.push(presentDir);
    if (process.platform === "win32") {
      fs.writeFileSync(
        path.join(presentDir, "docker.cmd"),
        "@echo off\r\nif \"%1\"==\"info\" (echo 27.1.1 & exit /b 0)\r\nexit /b 1\r\n"
      );
    } else {
      fs.writeFileSync(
        path.join(presentDir, "docker"),
        "#!/bin/sh\nif [ \"$1\" = \"info\" ]; then echo 27.1.1; exit 0; fi\nexit 1\n",
        { mode: 0o755 }
      );
    }
    const present = runCli(["doctor", "--json"], home, {
      PATH: `${presentDir}${path.delimiter}${process.env.PATH ?? ""}`,
    });
    expect(present.status, present.stderr + present.stdout).toBe(0);
    const presentPayload = JSON.parse(present.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    expect(presentPayload.checks.find((check) => check.id === "docker")?.status).toBe("pass");
    expect(presentPayload.checks.find((check) => check.id === "docker")?.summary).toContain("27.1.1");
  }, 15_000);

  it("skips live provider probing with --offline", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    writeOpenAiProvider(home, "http://127.0.0.1:1/v1");

    const result = runCli(["doctor", "--offline", "--json"], home);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      checks: Array<{ id: string; status: string; summary: string }>;
    };
    const provider = payload.checks.find((check) => check.id === "provider");
    expect(provider?.status).toBe("warn");
    expect(provider?.summary).toMatch(/offline|skip-network/i);
  }, 15_000);
});

describe("vanta doctor launch checks", () => {
  async function launchChecks(
    gateway: Partial<DoctorGateway> = {},
    probes: Partial<DoctorProbes> = {}
  ): Promise<Record<"gateway" | "port" | "ui", DoctorCheckResult>> {
    const report = await runChecks({
      layout: layoutFor(makeHome()),
      gateway: gatewayAt(gateway),
      probes: passingProbes(probes),
    });
    // Every problem needs a fix, in the data and in the printed report.
    for (const check of report.checks.filter((item) => item.status !== "pass")) {
      expect(check.remediation, check.id).toBeTruthy();
      expect(formatDoctorReport(report)).toContain(check.remediation!);
    }
    const find = (id: string) => report.checks.find((check) => check.id === id)!;
    return { gateway: find("gateway"), port: find("port"), ui: find("ui") };
  }

  async function startGateway(uiDistDir: string): Promise<number> {
    const gateway = await createGateway({
      workspaceRoot: makeHome(),
      token: "doctor-gateway-token-0123456789",
      port: 0,
      integrityCheckIntervalMs: 0,
      skillWatch: false,
      uiDistDir,
    });
    gateways.push(gateway);
    return gateway.port;
  }

  it("treats a stopped gateway as a warning and says how to start it", async () => {
    const checks = await launchChecks();
    expect(checks.gateway).toMatchObject({ status: "warn" });
    expect(checks.gateway.remediation).toContain("vanta console");
    expect(checks.port).toMatchObject({ status: "pass" });
    expect(checks.port.summary).toContain(`${port} (the default is 18789)`);
    expect(checks.port.summary).toContain("free");
    expect(checks.ui).toMatchObject({ status: "pass" });
  });

  it("passes when the gateway answers and serves the console", async () => {
    const live = await startGateway(uiDist);
    const checks = await launchChecks({ port: live, pid: process.pid, recordedPort: live });
    expect(checks.gateway.status).toBe("pass");
    expect(checks.gateway.summary).toContain(`http://127.0.0.1:${live}`);
    expect(checks.port).toMatchObject({ status: "pass" });
    expect(checks.port.summary).toContain(String(live));
    expect(checks.ui.status).toBe("pass");
    expect(checks.ui.summary).toContain(`http://127.0.0.1:${live}/`);
  });

  it("fails when the running gateway has no console to serve", async () => {
    const live = await startGateway(path.join(uiDist, "missing"));
    const checks = await launchChecks({ port: live });
    expect(checks.gateway.status).toBe("pass");
    expect(checks.ui.status).toBe("fail");
    expect(checks.ui.remediation).toContain("pnpm --filter @vanta-prime/ui build");
  });

  it("fails when the console is not built and the gateway is stopped", async () => {
    fs.rmSync(path.join(uiDist, "index.html"));
    const checks = await launchChecks();
    expect(checks.ui.status).toBe("fail");
    expect(checks.ui.summary).toContain(path.join(uiDist, "index.html"));
    expect(checks.ui.remediation).toContain("pnpm --filter @vanta-prime/ui build");
  });

  it("fails when the process is alive but does not answer", async () => {
    const checks = await launchChecks({ pid: process.pid, recordedPort: port });
    expect(checks.gateway.status).toBe("fail");
    expect(checks.gateway.remediation).toMatch(/vanta stop.*vanta console/);
  });

  it("reports the port the gateway really uses when it was asked about another", async () => {
    const live = await startGateway(uiDist);
    const checks = await launchChecks({ pid: process.pid, recordedPort: live });
    expect(checks.port.status).toBe("fail");
    expect(checks.port.summary).toContain("Port mismatch");
    expect(checks.port.remediation).toContain(`--port ${live}`);
    expect(checks.gateway.status).toBe("fail");
  });

  it("fails when another program holds the port, whether or not it speaks HTTP", async () => {
    const web = http.createServer((_req, res) => res.end('{"ok":true,"status":"live"}'));
    const silent = net.createServer((socket) => socket.destroy());
    for (const server of [web, silent]) {
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const taken = (server.address() as net.AddressInfo).port;
      const checks = await launchChecks({ port: taken });
      expect(checks.port.status).toBe("fail");
      expect(checks.port.summary).toContain("not by a working Vanta Prime gateway");
      expect(checks.port.remediation).toContain("vanta console --port 18789");
      expect(checks.gateway.status).toBe("warn");
    }
  });
});
