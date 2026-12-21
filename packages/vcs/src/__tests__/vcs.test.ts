import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuditLog,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import { SnapshotStore } from "@vanta-prime/verify";
import { VcsError, VcsService, type VcsApprovalRequest } from "../index.js";

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "vcs@example.test"]);
  git(dir, ["config", "user.name", "Vanta Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "primary\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
}

function enableVcs(
  workspace: string,
  keys: Array<"vcs.local" | "vcs.remotePush">,
  approval: "ask" | "allow" = "allow"
): PolicyEngine {
  let settings = loadDefaultSettings(workspace);
  const capabilities: Record<string, { enabled: boolean; approval: "ask" | "allow" }> = {};
  for (const key of keys) {
    capabilities[key] = { enabled: true, approval };
  }
  settings = applySettingsPatch(settings, { capabilities }, workspace);
  return new PolicyEngine(settings);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("git worktree isolation", () => {
  it("creates an isolated worktree, commits without dirtying the primary checkout, and cleans up", async () => {
    const workspace = tempDir("vp-vcs-");
    const auditDir = tempDir("vp-vcs-audit-");
    initRepo(workspace);
    const audit = new AuditLog(path.join(auditDir, "audit.db"));
    const policy = enableVcs(workspace, ["vcs.local"]);
    const service = new VcsService({
      workspaceRoot: workspace,
      policy,
      audit,
      requestApproval: async () => true,
    });

    const created = await service.create({ runId: "run_iso" });
    expect(created.branch).toBe("vanta/run-run_iso");
    expect(created.path).toBe(path.join(workspace, ".vanta", "worktrees", "run_iso"));
    expect(fs.existsSync(path.join(created.path, "README.md"))).toBe(true);

    fs.writeFileSync(path.join(created.path, "notes.txt"), "from worktree\n");
    const committed = await service.commit({
      runId: "run_iso",
      message: "worktree edit",
    });
    expect(committed.commitSha).toMatch(/^[a-f0-9]{40,64}$/);
    expect(fs.existsSync(path.join(workspace, "notes.txt"))).toBe(false);
    expect(git(workspace, ["status", "--porcelain"])).toBe("");
    expect(fs.readFileSync(path.join(workspace, "README.md"), "utf8")).toBe("primary\n");

    const preview = await service.diff({ runId: "run_iso" });
    expect(preview.commits.some((item) => item.subject === "worktree edit")).toBe(true);
    expect(preview.previewSha256).toMatch(/^[a-f0-9]{64}$/);

    const listed = service.list();
    expect(listed).toHaveLength(1);

    await service.remove({ runId: "run_iso" });
    expect(service.list()).toHaveLength(0);
    expect(fs.existsSync(created.path)).toBe(false);

    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("VCS_WORKTREE_CREATED");
    expect(codes).toContain("VCS_COMMIT");
    expect(codes).toContain("VCS_WORKTREE_REMOVED");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    policy.close();
  });
});

describe("vcs.remotePush hard invariants", () => {
  async function setup(options?: {
    grantLocal?: boolean;
    grantPush?: boolean;
    lockdown?: boolean;
    approve?: boolean | ((request: VcsApprovalRequest) => Promise<boolean> | boolean);
  }) {
    const workspace = tempDir("vp-vcs-push-");
    const remote = tempDir("vp-vcs-bare-");
    initRepo(workspace);
    git(remote, ["init", "--bare", "-b", "main"]);
    git(workspace, ["remote", "add", "origin", remote]);

    const audit = new AuditLog(path.join(workspace, "audit.db"));
    const keys: Array<"vcs.local" | "vcs.remotePush"> = [];
    if (options?.grantLocal !== false) keys.push("vcs.local");
    if (options?.grantPush) keys.push("vcs.remotePush");
    const policy = enableVcs(workspace, keys);
    const snapshots = new SnapshotStore({ workspaceRoot: workspace, auditLog: audit });
    const service = new VcsService({
      workspaceRoot: workspace,
      policy,
      audit,
      snapshots,
      isLockdownActive: () => options?.lockdown === true,
      requestApproval: async (request) => {
        if (typeof options?.approve === "function") {
          return await options.approve(request);
        }
        return options?.approve ?? true;
      },
    });
    const record = await service.create({ runId: "run_push" });
    fs.writeFileSync(path.join(record.path, "ship.txt"), "payload\n");
    await service.commit({ runId: "run_push", message: "ready to ship" });
    return { workspace, remote, audit, policy, service, record };
  }

  it("blocks push when vcs.remotePush is not granted", async () => {
    const { audit, policy, service } = await setup({ grantPush: false });
    await expect(service.remotePush({ runId: "run_push" })).rejects.toMatchObject({
      code: "VCS_PUSH_BLOCKED",
    });
    expect(audit.listAll().map((event) => event.code)).toContain("VCS_PUSH_BLOCKED");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    policy.close();
  });

  it("blocks push when capability is granted without approval", async () => {
    const { audit, policy, service, remote } = await setup({
      grantPush: true,
      approve: false,
    });
    await expect(service.remotePush({ runId: "run_push" })).rejects.toBeInstanceOf(VcsError);
    expect(() => git(remote, ["rev-parse", "refs/heads/vanta/run-run_push"])).toThrow();
    expect(audit.listAll().map((event) => event.code)).toContain("VCS_PUSH_BLOCKED");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    policy.close();
  });

  it("blocks push when the approved preview no longer matches", async () => {
    const { audit, policy, service, record, remote } = await setup({
      grantPush: true,
      approve: async () => {
        fs.writeFileSync(path.join(record.path, "tamper.txt"), "changed after preview\n");
        return true;
      },
    });
    await expect(service.remotePush({ runId: "run_push" })).rejects.toMatchObject({
      code: "VCS_PUSH_BLOCKED",
    });
    expect(() => git(remote, ["rev-parse", "refs/heads/vanta/run-run_push"])).toThrow();
    const blocked = audit.listAll().find((event) => event.code === "VCS_PUSH_BLOCKED");
    expect(blocked?.reason).toMatch(/preview/i);
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    policy.close();
  });

  it("blocks push under integrity lockdown", async () => {
    const workspace = tempDir("vp-vcs-lock-");
    const remote = tempDir("vp-vcs-lock-bare-");
    initRepo(workspace);
    git(remote, ["init", "--bare", "-b", "main"]);
    git(workspace, ["remote", "add", "origin", remote]);
    const audit = new AuditLog(path.join(workspace, "audit.db"));
    const policy = enableVcs(workspace, ["vcs.local", "vcs.remotePush"]);
    let lockdown = false;
    const service = new VcsService({
      workspaceRoot: workspace,
      policy,
      audit,
      isLockdownActive: () => lockdown,
      requestApproval: async () => true,
    });
    const record = await service.create({ runId: "run_lock" });
    fs.writeFileSync(path.join(record.path, "ship.txt"), "payload\n");
    await service.commit({ runId: "run_lock", message: "ready" });
    lockdown = true;
    await expect(service.remotePush({ runId: "run_lock" })).rejects.toMatchObject({
      code: "VCS_PUSH_BLOCKED",
    });
    await expect(service.commit({ runId: "run_lock", message: "nope" })).rejects.toMatchObject({
      code: "INTEGRITY_LOCKDOWN",
    });
    expect(audit.listAll().map((event) => event.code)).toContain("VCS_PUSH_BLOCKED");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    policy.close();
  });

  it("succeeds only when capability and matching diff-first approval are both present", async () => {
    const seen: VcsApprovalRequest[] = [];
    const { audit, policy, service, remote } = await setup({
      grantPush: true,
      approve: async (request) => {
        seen.push(request);
        return true;
      },
    });
    const pushed = await service.remotePush({ runId: "run_push", remote: "origin" });
    expect(pushed.preview.unifiedDiff.length + pushed.preview.commits.length).toBeGreaterThan(0);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.diffPreview).toContain("unified diff");
    expect(seen[0]?.argsSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(seen[0]?.args.previewSha256).toBe(pushed.preview.previewSha256);
    const remoteSha = git(remote, ["rev-parse", "refs/heads/vanta/run-run_push"]);
    expect(remoteSha).toBe(pushed.preview.headSha);
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("VCS_PUSH_APPROVED");
    expect(codes).toContain("VCS_PUSH_DONE");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    policy.close();
  });
});
