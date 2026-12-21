import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DockerCommandRunner } from "@vanta-prime/backends";
import {
  ProbeRunner,
  ProbeRunnerError,
  createIsolatedWorkspaceCopy,
  digestLiveWorkspace,
  resolveProbeBudget,
  validateCandidatePatches,
  type ProbeFixture,
} from "../index.js";

let workspace: string;
let staging: string;

function writeFile(rel: string, content: string): void {
  const target = path.join(workspace, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
}

function listRel(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(root, "");
  return out.sort();
}

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-probe-live-"));
  staging = fs.mkdtempSync(path.join(os.tmpdir(), "vp-probe-stage-"));
  writeFile("src/app.ts", "export const value = 1;\n");
  writeFile("marker.txt", "ok\n");
  writeFile(".vanta/secret.txt", "live-secret\n");
  writeFile("snapshots/snap.json", "{}\n");
  writeFile("verify/evidence/bundle.json", "{}\n");
  writeFile(".env", "TOKEN=should-not-copy\n");
  writeFile(".env.local", "TOKEN=also-secret\n");
  writeFile("vanta.db", "sqlite-bytes");
  writeFile("improve/lessons.db", "lessons");
  writeFile("audit.jsonl", "{}\n");
  writeFile("keys/server.pem", "-----BEGIN KEY-----\n");
  writeFile(".gateway-token", "gateway-token-value\n");
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(staging, { recursive: true, force: true });
});

describe("isolated workspace copy", () => {
  it("excludes secrets and control paths and never modifies the live workspace", async () => {
    const before = await digestLiveWorkspace(workspace);
    const copy = await createIsolatedWorkspaceCopy(workspace, staging);
    try {
      const copied = listRel(copy.copyDir);
      expect(copied).toContain("src/app.ts");
      expect(copied).toContain("marker.txt");
      expect(copied.some((rel) => rel.startsWith(".vanta/"))).toBe(false);
      expect(copied.some((rel) => rel.startsWith("snapshots/"))).toBe(false);
      expect(copied.some((rel) => rel.startsWith("verify/"))).toBe(false);
      expect(copied.some((rel) => rel.startsWith("improve/"))).toBe(false);
      expect(copied).not.toContain(".env");
      expect(copied).not.toContain(".env.local");
      expect(copied).not.toContain("vanta.db");
      expect(copied).not.toContain("audit.jsonl");
      expect(copied).not.toContain("keys/server.pem");
      expect(copied).not.toContain(".gateway-token");
      fs.writeFileSync(path.join(copy.copyDir, "marker.txt"), "changed-in-copy\n");
    } finally {
      await copy.cleanup();
    }
    const after = await digestLiveWorkspace(workspace);
    expect(after).toBe(before);
    expect(fs.readFileSync(path.join(workspace, "marker.txt"), "utf8")).toBe("ok\n");
    expect(fs.existsSync(copy.copyDir)).toBe(false);
  });
});

describe("candidate patch validation", () => {
  it("rejects path traversal and protected-path candidate patches", () => {
    expect(() =>
      validateCandidatePatches([{ path: "../outside.txt", content: "nope" }])
    ).toThrow(/traversal|escape|\.\./i);
    expect(() =>
      validateCandidatePatches([{ path: "policy/settings.json", content: "{}" }])
    ).toThrow(/protected/i);
    expect(() =>
      validateCandidatePatches([{ path: "verify/report.json", content: "{}" }])
    ).toThrow(/protected/i);
    expect(() =>
      validateCandidatePatches([{ path: "lockdown/state.json", content: "{}" }])
    ).toThrow(/protected/i);
    expect(() =>
      validateCandidatePatches([{ path: ".env", content: "TOKEN=x" }])
    ).toThrow(/protected/i);
  });
});

describe("ProbeRunner", () => {
  it("detects regressions when a baseline fixture passes and the candidate fails", async () => {
    const before = await digestLiveWorkspace(workspace);
    const runner = new ProbeRunner({ workspaceRoot: workspace, stagingBaseDir: staging });
    const fixtures: ProbeFixture[] = [
      {
        id: "marker-ok",
        description: "marker.txt stays ok",
        check: async (copyDir) => {
          const text = fs.readFileSync(path.join(copyDir, "marker.txt"), "utf8");
          return { passed: text.trim() === "ok", output: text };
        },
      },
    ];
    const run = await runner.run({
      fixtures,
      candidatePatches: [{ path: "marker.txt", content: "broken\n" }],
      isolation: "sandbox-copy",
      budget: resolveProbeBudget("local"),
    });
    expect(run.probeId).toMatch(/^prb_[a-f0-9]{12}$/);
    expect(run.baselinePassCount).toBe(1);
    expect(run.candidatePassCount).toBe(0);
    expect(run.regressions).toBeGreaterThanOrEqual(1);
    expect(run.status).toBe("failed");
    expect(run.fixtureResults[0]).toMatchObject({
      fixtureId: "marker-ok",
      baselinePassed: true,
      candidatePassed: false,
    });
    expect(await digestLiveWorkspace(workspace)).toBe(before);
    expect(fs.readFileSync(path.join(workspace, "marker.txt"), "utf8")).toBe("ok\n");
    const stored = runner.status(run.probeId);
    expect(stored?.status).toBe("failed");
    expect(fs.existsSync(path.join(workspace, "improve", "probes", `${run.probeId}.json`))).toBe(
      true
    );
  });

  it("enforces concurrencySlots = 1 on the local profile", async () => {
    let current = 0;
    let maxObserved = 0;
    const runner = new ProbeRunner({ workspaceRoot: workspace, stagingBaseDir: staging });
    const fixtures: ProbeFixture[] = [
      {
        id: "hold",
        description: "hold a slot briefly",
        check: async () => {
          current += 1;
          maxObserved = Math.max(maxObserved, current);
          await new Promise((resolve) => setTimeout(resolve, 80));
          current -= 1;
          return { passed: true, output: "ok" };
        },
      },
    ];
    const budget = resolveProbeBudget("local", { concurrencySlots: 4 });
    expect(budget.concurrencySlots).toBe(1);
    const runs = await Promise.all([
      runner.run({ fixtures, candidatePatches: [], isolation: "sandbox-copy", budget }),
      runner.run({ fixtures, candidatePatches: [], isolation: "sandbox-copy", budget }),
      runner.run({ fixtures, candidatePatches: [], isolation: "sandbox-copy", budget }),
    ]);
    expect(runs.every((run) => run.status === "passed")).toBe(true);
    expect(maxObserved).toBe(1);
    expect(runner.maxConcurrentObserved).toBe(1);
  });

  it("aborts an in-flight probe on kill() and cleans up the staging copy", async () => {
    const runner = new ProbeRunner({ workspaceRoot: workspace, stagingBaseDir: staging });
    let started: (() => void) | undefined;
    const startedGate = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fixtures: ProbeFixture[] = [
      {
        id: "hang",
        description: "wait until aborted",
        check: async (_copyDir, signal) => {
          started?.();
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 15_000);
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
              },
              { once: true }
            );
          });
          return { passed: true, output: "late" };
        },
      },
    ];
    const pending = runner.run({
      fixtures,
      candidatePatches: [],
      isolation: "sandbox-copy",
      budget: resolveProbeBudget("local", { maxWallClockMs: 20_000 }),
    });
    await startedGate;
    const liveId = runner.list().find((run) => run.status === "running")?.probeId;
    expect(liveId).toBeDefined();
    const copyDirs = fs.readdirSync(staging);
    expect(copyDirs.length).toBeGreaterThan(0);
    const killed = await runner.kill(liveId!, "operator kill switch");
    expect(killed.status).toBe("killed");
    const finished = await pending;
    expect(finished.status).toBe("killed");
    expect(fs.readdirSync(staging)).toEqual([]);
  });

  it("fails closed when docker isolation is requested and Docker is unavailable", async () => {
    const unavailable: DockerCommandRunner = async () => {
      const err = new Error("spawn docker ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    };
    const runner = new ProbeRunner({
      workspaceRoot: workspace,
      stagingBaseDir: staging,
      docker: { runner: unavailable },
    });
    await expect(
      runner.run({
        fixtures: [
          {
            id: "noop",
            description: "noop",
            check: async () => ({ passed: true, output: "ok" }),
          },
        ],
        candidatePatches: [],
        isolation: "docker",
        budget: resolveProbeBudget("local"),
      })
    ).rejects.toSatisfy((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      return (
        (err instanceof ProbeRunnerError && err.code === "DOCKER_UNAVAILABLE") ||
        message.includes("DOCKER_UNAVAILABLE")
      );
    });
    expect(fs.readdirSync(staging)).toEqual([]);
  });

  it("recovers in-flight probe records as killed after a restart", async () => {
    const probeId = `prb_${crypto.randomBytes(6).toString("hex")}`;
    const dir = path.join(workspace, "improve", "probes");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${probeId}.json`),
      `${JSON.stringify(
        {
          probeId,
          status: "running",
          isolation: "sandbox-copy",
          profile: "local",
          baselinePassCount: 0,
          candidatePassCount: 0,
          totalFixtures: 1,
          regressions: 0,
          fixtureResults: [],
          candidateDiffSha256: "a".repeat(64),
          evidenceRefs: [],
          usage: { rounds: 0, activeMs: 0, tokens: 0 },
          createdAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
        },
        null,
        2
      )}\n`
    );
    const runner = new ProbeRunner({ workspaceRoot: workspace, stagingBaseDir: staging });
    runner.recoverOnBoot();
    const recovered = runner.status(probeId);
    expect(recovered?.status).toBe("killed");
    expect(recovered?.error).toBe("gateway_restarted");
  });
});
