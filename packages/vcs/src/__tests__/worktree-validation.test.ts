import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import { VcsService, WorktreeManager, type WorktreeRecord } from "../index.js";

const REFUSED = "VCS_WORKTREE_RECORD_REFUSED";
const ROOT_REFUSED = "VCS_WORKTREE_ROOT_REFUSED";

let base: string;
let workspace: string;
let outside: string;
let audit: AuditLog;
let policies: PolicyEngine[];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "vcs@example.test"]);
  git(dir, ["config", "user.name", "Vanta Test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(dir, "README.md"), "primary\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
}

function makeService(enabled = true): VcsService {
  const settings = applySettingsPatch(
    loadDefaultSettings(workspace),
    { capabilities: { "vcs.local": { enabled, approval: "allow" } } },
    workspace
  );
  const policy = new PolicyEngine(settings);
  policies.push(policy);
  return new VcsService({
    workspaceRoot: workspace,
    policy,
    audit,
    requestApproval: async () => true,
  });
}

const controlDir = () => path.join(workspace, ".vanta");
const rootDir = () => path.join(controlDir(), "worktrees");
const indexFile = () => path.join(controlDir(), "worktrees.json");

function record(runId: string, overrides: Partial<Record<keyof WorktreeRecord, unknown>> = {}) {
  return {
    runId,
    path: path.join(rootDir(), runId),
    branch: `vanta/run-${runId}`,
    createdAt: new Date().toISOString(),
    headSha: "a".repeat(40),
    ...overrides,
  };
}

function writeIndex(worktrees: unknown[], dir = controlDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "worktrees.json"), JSON.stringify({ worktrees }));
}

function seed(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "keep.txt"), "keep\n");
  return dir;
}

function survived(dir: string): boolean {
  return fs.existsSync(path.join(dir, "keep.txt"));
}

function link(target: string, at: string): void {
  fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
}

function refusals(code = REFUSED) {
  return audit.listAll().filter((event) => event.code === code && event.outcome === "block");
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "vp-vcs-val-"));
  workspace = path.join(base, "repo");
  fs.mkdirSync(workspace);
  outside = seed(path.join(base, "outside"));
  initRepo(workspace);
  audit = new AuditLog(path.join(base, "audit.db"));
  policies = [];
});

afterEach(() => {
  audit.close();
  for (const policy of policies) policy.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("worktree index record validation", () => {
  it("refuses and audits a forged record pointing outside the workspace", async () => {
    writeIndex([record("run_forged", { path: outside })]);
    const service = makeService();
    await service.teardownAll();
    expect(survived(outside)).toBe(true);
    expect(refusals().length).toBeGreaterThan(0);
    expect(audit.listAll().map((event) => event.code)).not.toContain("VCS_WORKTREE_REMOVED");
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("refuses a forged record on every direct operation and hides it from list", async () => {
    writeIndex([record("run_forged", { path: outside })]);
    const service = makeService();
    expect(service.list()).toEqual([]);
    const expected = { code: "WORKTREE_RECORD_REFUSED" };
    await expect(service.remove({ runId: "run_forged" })).rejects.toMatchObject(expected);
    await expect(
      service.remove({ runId: "run_forged", automated: true })
    ).rejects.toMatchObject(expected);
    await expect(service.diff({ runId: "run_forged" })).rejects.toMatchObject(expected);
    await expect(
      service.commit({ runId: "run_forged", message: "nope" })
    ).rejects.toMatchObject(expected);
    await expect(service.applyBack({ runId: "run_forged" })).rejects.toMatchObject(expected);
    await expect(service.remotePush({ runId: "run_forged" })).rejects.toMatchObject({
      code: "VCS_PUSH_BLOCKED",
    });
    expect(survived(outside)).toBe(true);
    expect(refusals().length).toBeGreaterThanOrEqual(7);
  });

  it("refuses traversal paths and other paths that differ from the derived path", async () => {
    const sibling = seed(path.join(workspace, "src"));
    const other = seed(path.join(rootDir(), "other"));
    const candidates = [
      [rootDir(), "..", "..", "..", "outside"].join(path.sep),
      [rootDir(), "..", "..", "src"].join(path.sep),
      path.join("..", "outside"),
      sibling,
      workspace,
      rootDir(),
      other,
      `${rootDir()}-evil`,
    ];
    seed(`${rootDir()}-evil`);
    seed(workspace);
    seed(rootDir());
    const service = makeService();
    for (const candidate of candidates) {
      writeIndex([record("run_trav", { path: candidate })]);
      await expect(service.remove({ runId: "run_trav" })).rejects.toMatchObject({
        code: "WORKTREE_RECORD_REFUSED",
      });
      await service.teardownAll();
    }
    for (const dir of [outside, sibling, other, workspace, rootDir(), `${rootDir()}-evil`]) {
      expect(survived(dir)).toBe(true);
    }
  });

  it("refuses a record whose branch differs from the derived branch", async () => {
    const service = makeService();
    const created = await service.create({ runId: "run_branch" });
    git(workspace, ["branch", "precious"]);
    writeIndex([{ ...created, branch: "precious" }]);
    await expect(service.remove({ runId: "run_branch" })).rejects.toMatchObject({
      code: "WORKTREE_RECORD_REFUSED",
    });
    await service.teardownAll();
    expect(git(workspace, ["branch", "--list", "precious"])).toContain("precious");
    expect(fs.existsSync(created.path)).toBe(true);
    expect(refusals().length).toBeGreaterThan(0);
  });

  it("refuses malformed records and invalid run IDs without breaking teardown", async () => {
    const service = makeService();
    const good = await service.create({ runId: "run_good" });
    writeIndex([
      null,
      "junk",
      record("../../outside", { path: outside }),
      record(" run_pad ", { path: outside }),
      { ...record("run_num"), runId: 7 },
      record("run_obj", { path: { nested: true } }),
      record("run_sha", { headSha: 12 }),
      good,
    ]);
    await service.teardownAll();
    expect(fs.existsSync(good.path)).toBe(false);
    expect(survived(outside)).toBe(true);
    expect(refusals().length).toBeGreaterThanOrEqual(7);
  });

  it("audits an unparseable index and still completes teardown", async () => {
    fs.mkdirSync(controlDir());
    fs.writeFileSync(indexFile(), "{not json");
    await expect(makeService().teardownAll()).resolves.toBeUndefined();
    expect(refusals().length).toBeGreaterThan(0);
  });

  it("refuses a well-formed record for a directory Vanta did not create", async () => {
    const planted = seed(path.join(rootDir(), "run_planted"));
    git(workspace, ["branch", "vanta/run-run_planted"]);
    writeIndex([record("run_planted")]);
    const service = makeService();
    await service.teardownAll();
    expect(survived(planted)).toBe(true);
    expect(git(workspace, ["branch", "--list", "vanta/run-run_planted"])).toContain(
      "vanta/run-run_planted"
    );
    expect(refusals().length).toBeGreaterThan(0);
  });

  it("refuses a directory whose .git file points at another repository", async () => {
    const foreign = path.join(base, "foreign");
    fs.mkdirSync(foreign);
    initRepo(foreign);
    fs.mkdirSync(rootDir(), { recursive: true });
    const target = path.join(rootDir(), "run_foreign");
    git(foreign, ["worktree", "add", "-b", "vanta/run-run_foreign", target, "HEAD"]);
    seed(target);
    writeIndex([record("run_foreign")]);
    await makeService().teardownAll();
    expect(survived(target)).toBe(true);
    expect(refusals().length).toBeGreaterThan(0);
  });

  it("leaves records from an earlier session alone when vcs.local is disabled", async () => {
    const created = await makeService().create({ runId: "run_old" });
    await makeService(false).teardownAll();
    expect(fs.existsSync(created.path)).toBe(true);
    expect(refusals("VCS_WORKTREE_TEARDOWN_SKIPPED").length).toBe(1);
  });
});

describe("symlinked worktree roots and targets", () => {
  it("refuses to create a worktree under a symlinked worktree root", async () => {
    fs.mkdirSync(controlDir());
    link(outside, rootDir());
    await expect(makeService().create({ runId: "run_new" })).rejects.toMatchObject({
      code: "WORKTREE_ROOT_UNSAFE",
    });
    expect(fs.readdirSync(outside)).toEqual(["keep.txt"]);
    expect(refusals(ROOT_REFUSED).length).toBeGreaterThan(0);
  });

  it("refuses records when the worktree root is a symlink", async () => {
    const victim = seed(path.join(outside, "run_root"));
    writeIndex([record("run_root")]);
    link(outside, rootDir());
    const service = makeService();
    await expect(service.remove({ runId: "run_root" })).rejects.toMatchObject({
      code: "WORKTREE_ROOT_UNSAFE",
    });
    await service.teardownAll();
    expect(survived(victim)).toBe(true);
    expect(refusals(ROOT_REFUSED).length).toBeGreaterThanOrEqual(2);
  });

  it("refuses a symlinked .vanta control directory", async () => {
    const victim = seed(path.join(outside, "worktrees", "run_ctl"));
    writeIndex([record("run_ctl")], outside);
    const before = fs.readFileSync(path.join(outside, "worktrees.json"), "utf8");
    link(outside, controlDir());
    const service = makeService();
    await expect(service.create({ runId: "run_new" })).rejects.toMatchObject({
      code: "WORKTREE_ROOT_UNSAFE",
    });
    await service.teardownAll();
    expect(survived(victim)).toBe(true);
    expect(fs.readFileSync(path.join(outside, "worktrees.json"), "utf8")).toBe(before);
    expect(refusals(ROOT_REFUSED).length).toBeGreaterThan(0);
  });

  it("refuses a symlinked worktree target", async () => {
    fs.mkdirSync(rootDir(), { recursive: true });
    const target = path.join(rootDir(), "run_link");
    link(outside, target);
    writeIndex([record("run_link")]);
    const service = makeService();
    await expect(service.remove({ runId: "run_link" })).rejects.toMatchObject({
      code: "WORKTREE_RECORD_REFUSED",
    });
    await service.teardownAll();
    expect(survived(outside)).toBe(true);
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(refusals().length).toBeGreaterThan(0);
  });

  it("refuses a created worktree that was later swapped for a symlink", async () => {
    const service = makeService();
    const created = await service.create({ runId: "run_swap" });
    fs.renameSync(created.path, path.join(base, "moved"));
    link(outside, created.path);
    await expect(service.diff({ runId: "run_swap" })).rejects.toMatchObject({
      code: "WORKTREE_RECORD_REFUSED",
    });
    await service.teardownAll();
    expect(survived(outside)).toBe(true);
    expect(fs.lstatSync(created.path).isSymbolicLink()).toBe(true);
  });

  it("refuses a dangling symlink at the target path on create", async () => {
    fs.mkdirSync(rootDir(), { recursive: true });
    const missing = path.join(base, "missing");
    link(missing, path.join(rootDir(), "run_dangle"));
    await expect(makeService().create({ runId: "run_dangle" })).rejects.toMatchObject({
      code: "WORKTREE_EXISTS",
    });
    expect(fs.existsSync(missing)).toBe(false);
  });

  it("refuses a symlinked index file", async () => {
    const foreignIndex = path.join(outside, "index.json");
    const content = JSON.stringify({ worktrees: [record("run_idx", { path: outside })] });
    fs.writeFileSync(foreignIndex, content);
    fs.mkdirSync(controlDir());
    fs.symlinkSync(foreignIndex, indexFile(), "file");
    const service = makeService();
    await expect(service.create({ runId: "run_new" })).rejects.toMatchObject({
      code: "WORKTREE_ROOT_UNSAFE",
    });
    await service.teardownAll();
    expect(fs.readFileSync(foreignIndex, "utf8")).toBe(content);
    expect(survived(outside)).toBe(true);
  });
});

describe("normal worktree lifecycle", () => {
  it("creates, lists, removes, and tears down worktrees in a real repo", async () => {
    const service = makeService();
    const first = await service.create({ runId: "run_one" });
    const second = await service.create({ runId: "run_two" });
    expect(first.path).toBe(path.join(rootDir(), "run_one"));
    expect(first.branch).toBe("vanta/run-run_one");
    expect(service.list()).toEqual([first, second]);

    fs.writeFileSync(path.join(first.path, "a.txt"), "a\n");
    const committed = await service.commit({ runId: "run_one", message: "add a" });
    expect(committed.record.headSha).not.toBe(first.headSha);

    await service.remove({ runId: "run_one" });
    expect(fs.existsSync(first.path)).toBe(false);
    await service.teardownAll();
    expect(fs.existsSync(second.path)).toBe(false);
    expect(service.list()).toEqual([]);
    expect(git(workspace, ["branch", "--list", "vanta/*"])).toBe("");
    expect(refusals()).toEqual([]);
    expect(refusals(ROOT_REFUSED)).toEqual([]);
  });

  it("cleans up worktrees created in this session even after vcs.local is disabled", async () => {
    const service = makeService();
    const created = await service.create({ runId: "run_mine" });
    policies[0]!.updateSettings(loadDefaultSettings(workspace));
    await service.teardownAll();
    expect(fs.existsSync(created.path)).toBe(false);
  });

  it("still removes a locked worktree through the confined fallback", async () => {
    const manager = new WorktreeManager(workspace);
    const created = await manager.create("run_locked");
    link(outside, path.join(created.path, "inner-link"));
    git(workspace, ["worktree", "lock", created.path]);
    await manager.removeAll();
    expect(fs.existsSync(created.path)).toBe(false);
    expect(survived(outside)).toBe(true);
  });
});
