import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  confineToWorkspace,
  loadDefaultSettings,
  parseSettings,
  type CapabilityKey,
} from "../index.js";

const INDEX = ".vanta/worktrees.json";
let workspace: string;
let policy: PolicyEngine;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-policy-wt-"));
  fs.mkdirSync(path.join(workspace, ".vanta"));
  fs.writeFileSync(path.join(workspace, INDEX), '{"worktrees":[]}');
  policy = new PolicyEngine(
    applySettingsPatch(
      loadDefaultSettings(workspace),
      {
        capabilities: {
          "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
          "filesystem.deleteWorkspace": { enabled: true, approval: "allow" },
        },
      },
      workspace
    )
  );
});

afterEach(() => {
  policy.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

function evaluate(
  toolName: string,
  args: Record<string, unknown>,
  requiredCapability: CapabilityKey = "filesystem.writeWorkspace"
) {
  return policy.evaluate({
    agentId: "primary",
    sessionId: "s1",
    toolName,
    requiredCapability,
    args,
    backend: "local",
    regulatoryMode: false,
  });
}

const blocked = { action: "block", blockedBy: { code: "SENSITIVE_FILE_BLOCKED" } };

describe("worktree index protection", () => {
  it("lists the worktree index in default and persisted blocked paths", () => {
    expect(loadDefaultSettings(workspace).blockedPathPatterns).toContain(INDEX);
    expect(parseSettings({ blockedPathPatterns: [] }, workspace).blockedPathPatterns).toContain(
      INDEX
    );
  });

  it("blocks fs_write to the worktree index", async () => {
    expect(await evaluate("fs_write", { path: INDEX, content: "{}" })).toMatchObject(blocked);
    fs.rmSync(path.join(workspace, INDEX));
    expect(await evaluate("fs_write", { path: INDEX, content: "{}" })).toMatchObject(blocked);
  });

  it("blocks delete and edit tools targeting the worktree index", async () => {
    expect(
      await evaluate("fs_delete", { path: INDEX }, "filesystem.deleteWorkspace")
    ).toMatchObject(blocked);
    expect(await evaluate("fs_edit", { path: INDEX })).toMatchObject(blocked);
    expect(await evaluate("fs_edit", { file: INDEX })).toMatchObject(blocked);
    expect(await evaluate("fs_edit", { targetPath: INDEX })).toMatchObject(blocked);
  });

  it("blocks alternate spellings and aliases of the worktree index", async () => {
    fs.symlinkSync(
      path.join(workspace, ".vanta"),
      path.join(workspace, "alias"),
      process.platform === "win32" ? "junction" : "dir"
    );
    for (const target of [
      `./${INDEX}`,
      ".vanta//worktrees.json",
      "sub/../.vanta/worktrees.json",
      path.join(workspace, INDEX),
      "alias/worktrees.json",
      ".VANTA/Worktrees.JSON",
      ".vanta/worktrees.json.tmp",
    ]) {
      expect(await evaluate("fs_write", { path: target }), target).toMatchObject(blocked);
    }
  });

  it("enforces protection even when no blocked patterns are supplied", () => {
    expect(confineToWorkspace(workspace, INDEX, [])).toMatchObject({
      ok: false,
      code: "SENSITIVE_FILE_BLOCKED",
    });
  });

  it("still allows ordinary workspace files", async () => {
    for (const target of ["notes.txt", "worktrees.json", ".vanta/worktrees/run_a/notes.txt"]) {
      expect(await evaluate("fs_write", { path: target, content: "x" })).toMatchObject({
        action: "allow",
      });
    }
  });
});
