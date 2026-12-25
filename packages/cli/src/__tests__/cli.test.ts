import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { SnapshotStore } from "@vanta-prime/verify";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const cliSrc = path.join(repoRoot, "packages/cli/src/bin.ts");
const homes: string[] = [];

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vp-cli-"));
  homes.push(home);
  return home;
}

function modeOf(filePath: string): number {
  return fs.statSync(filePath).mode & 0o777;
}

function runCli(args: string[], home: string, extraEnv: NodeJS.ProcessEnv = {}): CliResult {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", cliSrc, "--home", home, ...args],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        VANTA_HOME: home,
        ...extraEnv,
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

describe("vanta CLI", () => {
  it("initializes a 0700 home, 0600 token, and settings, and refuses to clobber the token", () => {
    const home = makeHome();
    fs.rmSync(home, { recursive: true, force: true });

    const first = runCli(["init"], home);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain(path.join(home, "gateway.token"));
    expect(first.stdout).not.toMatch(/[a-f0-9]{64}/);
    if (process.platform !== "win32") {
      expect(modeOf(home)).toBe(0o700);
      expect(modeOf(path.join(home, "gateway.token"))).toBe(0o600);
    }
    expect(fs.existsSync(path.join(home, "settings.json"))).toBe(true);
    expect(fs.existsSync(path.join(home, "workspace"))).toBe(true);
    expect(fs.existsSync(path.join(home, "data"))).toBe(true);

    const original = fs.readFileSync(path.join(home, "gateway.token"), "utf8");
    const second = runCli(["init"], home);
    expect(second.status).not.toBe(0);
    expect(fs.readFileSync(path.join(home, "gateway.token"), "utf8")).toBe(original);

    const forced = runCli(["init", "--force", "--show-token"], home);
    expect(forced.status).toBe(0);
    const rotated = fs.readFileSync(path.join(home, "gateway.token"), "utf8");
    expect(rotated).not.toBe(original);
    expect(forced.stdout).toContain(rotated.trim());
  });

  it("rotates the token atomically with 0600 perms and audits TOKEN_ROTATED", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const auditPath = path.join(home, "data", "audit.sqlite");
    const audit = new AuditLog(auditPath);
    audit.append({
      sessionId: "test",
      agentId: "operator",
      toolName: "seed",
      hookId: "test",
      outcome: "allow",
    });
    audit.close();

    const before = fs.readFileSync(path.join(home, "gateway.token"), "utf8");
    const rotated = runCli(["token", "rotate"], home);
    expect(rotated.status).toBe(0);
    expect(rotated.stdout).not.toContain(before.trim());
    const after = fs.readFileSync(path.join(home, "gateway.token"), "utf8");
    expect(after).not.toBe(before);
    expect(after.trim()).toMatch(/^[a-f0-9]{64}$/);
    if (process.platform !== "win32") {
      expect(modeOf(path.join(home, "gateway.token"))).toBe(0o600);
    }

    const verified = new AuditLog(auditPath);
    const events = verified.tail(10);
    expect(events.some((event) => event.code === "TOKEN_ROTATED")).toBe(true);
    expect(verified.verifyChain().ok).toBe(true);
    verified.close();
  });

  it("starts, reports status, stops, and cleans a stale PID file", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const port = await freePort();

    const started = runCli(["start", "--port", String(port)], home);
    expect(started.status, started.stderr + started.stdout).toBe(0);
    expect(started.stdout).toContain(`127.0.0.1:${port}`);

    const pid = Number(fs.readFileSync(path.join(home, "gateway.pid"), "utf8").trim());
    expect(isAlive(pid)).toBe(true);

    const status = runCli(["status", "--port", String(port), "--json"], home);
    expect(status.status).toBe(0);
    const parsed = JSON.parse(status.stdout) as {
      running: boolean;
      pid: number;
      integrityLockdown: boolean;
    };
    expect(parsed.running).toBe(true);
    expect(parsed.pid).toBe(pid);
    expect(parsed.integrityLockdown).toBe(false);

    const stopped = runCli(["stop"], home);
    expect(stopped.status).toBe(0);
    expect(fs.existsSync(path.join(home, "gateway.pid"))).toBe(false);

    fs.writeFileSync(path.join(home, "gateway.pid"), "999999\n", { mode: 0o600 });
    const stale = runCli(["stop"], home);
    expect(stale.status).toBe(0);
    expect(fs.existsSync(path.join(home, "gateway.pid"))).toBe(false);
  }, 30_000);

  it("verifies a clean audit chain and fails after a tampered row", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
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

    const clean = runCli(["audit", "verify"], home);
    expect(clean.status).toBe(0);
    expect(clean.stdout.toLowerCase()).toContain("verified");

    const db = new Database(auditPath);
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
    db.close();

    const tampered = runCli(["audit", "verify"], home);
    expect(tampered.status).not.toBe(0);
    expect(`${tampered.stdout}${tampered.stderr}`).toMatch(/row 1|failed/i);
  });

  it("lists and restores snapshots, and refuses rollback on a tampered chain", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const workspace = path.join(home, "workspace");
    const auditPath = path.join(home, "data", "audit.sqlite");
    const target = path.join(workspace, "notes.txt");
    fs.writeFileSync(target, "original");

    const audit = new AuditLog(auditPath);
    const store = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
    const snapshot = store.takeSnapshot({
      path: "notes.txt",
      beforeContent: "original",
      afterContent: "changed",
      sessionId: "s1",
      agentId: "operator",
      toolName: "fs_write",
    });
    audit.close();
    fs.writeFileSync(target, "changed");

    const listed = runCli(["rollback", "--list"], home);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain(snapshot.id);

    const restored = runCli(["rollback", snapshot.id], home);
    expect(restored.status).toBe(0);
    expect(fs.readFileSync(target, "utf8")).toBe("original");

    fs.writeFileSync(target, "changed");
    const db = new Database(auditPath);
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE code = 'SNAPSHOT_TAKEN'").run();
    db.close();

    const refused = runCli(["rollback", snapshot.id], home);
    expect(refused.status).not.toBe(0);
    expect(`${refused.stdout}${refused.stderr}`).toContain("ROLLBACK_REFUSED_INTEGRITY");
    expect(fs.readFileSync(target, "utf8")).toBe("changed");
  });

  it("passes doctor on an initialized home and flags world-readable token permissions", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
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

    // A console build and a free port, so only this home decides the result.
    fs.writeFileSync(path.join(home, "index.html"), "console");
    const env = { VANTA_UI_DIST_DIR: home };
    const doctor = ["doctor", "--port", String(await freePort())];
    const healthy = runCli(doctor, home, env);
    expect(healthy.status, healthy.stderr + healthy.stdout).toBe(0);
    expect(healthy.stdout).toContain("PASS");

    if (process.platform !== "win32") {
      fs.chmodSync(path.join(home, "gateway.token"), 0o644);
      const bad = runCli(doctor, home, env);
      expect(bad.status).not.toBe(0);
      expect(`${bad.stdout}${bad.stderr}`).toMatch(/0600|0644|token/i);
    }
  });

  it("lists providers from settings.json and tests a mock provider without env LLM vars", () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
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

    const listed = runCli(["providers", "list", "--json"], home, {
      VANTA_LLM_URL: "",
      VANTA_LLM_BASE_URL: "",
      VANTA_LLM_MODEL: "",
      VANTA_LLM_API_KEY: "",
    });
    expect(listed.status, listed.stderr + listed.stdout).toBe(0);
    const payload = JSON.parse(listed.stdout) as {
      activeId: string;
      entries: Array<{ id: string; secretStatus: string }>;
    };
    expect(payload.activeId).toBe("mock-local");
    expect(payload.entries[0]?.secretStatus).toBe("none");
    expect(listed.stdout).not.toMatch(/sk-/);

    const tested = runCli(["providers", "test", "mock-local", "--json"], home);
    expect(tested.status, tested.stderr + tested.stdout).toBe(0);
    const testPayload = JSON.parse(tested.stdout) as { ok: boolean; model: string };
    expect(testPayload.ok).toBe(true);
    expect(testPayload.model).toBe("mock-model");

    const roles = runCli(["providers", "roles", "--json"], home, {
      VANTA_LLM_URL: "",
      VANTA_LLM_BASE_URL: "",
      VANTA_LLM_MODEL: "",
      VANTA_LLM_API_KEY: "",
    });
    expect(roles.status, roles.stderr + roles.stdout).toBe(0);
    const rolesPayload = JSON.parse(roles.stdout) as {
      roles: { chat: { chain: string[] } };
    };
    expect(rolesPayload.roles.chat.chain).toEqual(["mock-local"]);
  });

  it("starts from settings.json providers without VANTA_LLM_URL", async () => {
    const home = makeHome();
    expect(runCli(["init"], home).status).toBe(0);
    const port = await freePort();
    const started = runCli(["start", "--port", String(port)], home, {
      VANTA_LLM_URL: "",
      VANTA_LLM_BASE_URL: "",
      VANTA_LLM_MODEL: "",
    });
    expect(started.status, started.stderr + started.stdout).toBe(0);
    const stopped = runCli(["stop"], home);
    expect(stopped.status).toBe(0);
  }, 30_000);

  it("documents the Phase 4.5 improve command surface", () => {
    const home = makeHome();
    const help = runCli(["--help"], home);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("improve candidates show <id>");
    expect(help.stdout).toContain("improve promotions approve <candidateId>");
    expect(help.stdout).toContain("improve evidence show <id>");
    expect(help.stdout).toContain("improve lessons show <id>");
    expect(help.stdout).toContain("improve demo");
    expect(help.stdout).toContain("demo d5");
    expect(help.stdout).toContain("artifacts list");
    expect(help.stdout).toContain("artifacts verify");
    expect(help.stdout).toContain("channels list");
    expect(help.stdout).toContain("channels send");
    expect(help.stdout).toContain("channels receipts");
    expect(help.stdout).toContain("scheduler history");
    expect(help.stdout).toContain("scheduler receipts");
    expect(help.stdout).toContain("scheduler missed");
  });

  it("shows scheduler usage without importing the scheduler runtime", () => {
    const home = makeHome();
    const usage = runCli(["scheduler"], home);
    expect(usage.status).not.toBe(0);
    expect(usage.stderr + usage.stdout).toContain("vanta scheduler history");
    const source = fs.readFileSync(path.join(repoRoot, "packages/cli/src/scheduler.ts"), "utf8");
    expect(source.includes("@vanta-prime/scheduler")).toBe(false);
    expect(source.includes("better-sqlite3")).toBe(false);
  });

  it("accepts install.sh as valid bash", () => {
    const result = spawnSync("bash", ["-n", path.join(repoRoot, "install.sh")], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(repoRoot, "install.sh")).mode & 0o111).toBeTruthy();
    }
  });
});
