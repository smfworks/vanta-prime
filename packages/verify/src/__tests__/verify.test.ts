import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
} from "@vanta-prime/policy";
import {
  LlmModelJudge,
  Verifier,
  canonicalJson,
  createProposal,
  sha256Hex,
  writeEvidenceRecord,
  type LlmProvider,
  type VerifiableTool,
} from "../index.js";

let workspace: string;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-verify-"));
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

function makePolicy(): PolicyEngine {
  const settings = applySettingsPatch(
    loadDefaultSettings(workspace),
    {
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: true, approval: "allow" },
      },
    },
    workspace
  );
  return new PolicyEngine(settings);
}

const readTool: VerifiableTool = {
  name: "fs_read",
  requiredCapability: "filesystem.readWorkspace",
  verify(args) {
    if (typeof args.path !== "string" || args.path.length === 0) {
      return { passed: false, reason: "path must be a non-empty string" };
    }
    return { passed: true };
  },
  postVerify(_args, result) {
    if (typeof result !== "string") {
      return { passed: false, reason: "read result must be a string" };
    }
    return { passed: true };
  },
};

describe("createProposal", () => {
  it("hashes canonical args independently of key order", () => {
    const a = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt", extra: 1 },
    });
    const b = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { extra: 1, path: "notes.txt" },
    });
    expect(a.argsSha256).toBe(b.argsSha256);
    expect(a.argsSha256).toBe(sha256Hex(canonicalJson({ extra: 1, path: "notes.txt" })));
  });
});

describe("evidence store", () => {
  it("returns a digest without a workspace and writes content-addressed files when configured", () => {
    const payload = { hello: "world" };
    const memoryOnly = writeEvidenceRecord("proposal", payload);
    expect(memoryOnly.sha256).toHaveLength(64);
    expect(memoryOnly.path).toBeUndefined();

    const stored = writeEvidenceRecord("proposal", payload, workspace);
    expect(stored.sha256).toBe(memoryOnly.sha256);
    expect(stored.path).toBe(path.join(workspace, "evidence", `${stored.sha256}.json`));
    const written = JSON.parse(fs.readFileSync(stored.path!, "utf8")) as {
      kind: string;
      payload: { hello: string };
    };
    expect(written.kind).toBe("proposal");
    expect(written.payload.hello).toBe("world");
  });
});

describe("Verifier", () => {
  it("passes deterministic checks and stores a verdict digest", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({ policy, workspaceRoot: workspace });
    const proposal = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt" },
    });
    const verdict = await verifier.verify(proposal, readTool, {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
      approvalSatisfied: true,
    });
    expect(verdict.status).toBe("pass");
    expect(verdict.evidenceSha256).toHaveLength(64);
    expect(
      fs.existsSync(path.join(workspace, "evidence", `${verdict.evidenceSha256}.json`))
    ).toBe(true);
    policy.close();
  });

  it("fails deterministic property checks", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({ policy, workspaceRoot: workspace });
    const proposal = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "" },
    });
    const verdict = await verifier.verify(proposal, readTool, {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
      approvalSatisfied: true,
    });
    expect(verdict.status).toBe("fail");
    expect(verdict.reasons.join(" ")).toContain("path must be a non-empty string");
    policy.close();
  });

  it("fails closed when a property check throws", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({ policy, workspaceRoot: workspace });
    const throwing: VerifiableTool = {
      name: "fs_read",
      requiredCapability: "filesystem.readWorkspace",
      verify() {
        throw new Error("check exploded");
      },
    };
    const proposal = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt" },
    });
    const verdict = await verifier.verify(proposal, throwing, {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
      approvalSatisfied: true,
    });
    expect(verdict.status).toBe("fail");
    expect(verdict.reasons.join(" ")).toContain("check exploded");
    policy.close();
  });

  it("fails closed when a property check times out", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({
      policy,
      workspaceRoot: workspace,
      timeoutMs: 20,
    });
    const slow: VerifiableTool = {
      name: "fs_read",
      requiredCapability: "filesystem.readWorkspace",
      verify() {
        return new Promise(() => {
          // never resolves
        });
      },
    };
    const proposal = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt" },
    });
    const verdict = await verifier.verify(proposal, slow, {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
      approvalSatisfied: true,
    });
    expect(verdict.status).toBe("fail");
    expect(verdict.reasons.join(" ").toLowerCase()).toContain("timed out");
    policy.close();
  });

  it("lets a model judge veto but never override a deterministic fail", async () => {
    const policy = makePolicy();
    const judgeProvider: LlmProvider = {
      id: "judge",
      async complete() {
        return { content: '{"veto": false, "reasons": []}' };
      },
    };
    const verifier = new Verifier({
      policy,
      workspaceRoot: workspace,
      judge: new LlmModelJudge({ provider: judgeProvider, model: "judge-model" }),
    });

    const failing = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "" },
    });
    const failed = await verifier.verify(failing, readTool, {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
      approvalSatisfied: true,
    });
    expect(failed.status).toBe("fail");
    expect(failed.judgeUsed).toBe(false);

    const vetoProvider: LlmProvider = {
      id: "judge",
      async complete() {
        return { content: '{"veto": true, "reasons": ["unsafe path"]}' };
      },
    };
    const vetoing = new Verifier({
      policy,
      workspaceRoot: workspace,
      judge: new LlmModelJudge({ provider: vetoProvider, model: "judge-model" }),
    });
    const passingArgs = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt" },
    });
    const vetoed = await vetoing.verify(passingArgs, readTool, {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
      approvalSatisfied: true,
    });
    expect(vetoed.status).toBe("fail");
    expect(vetoed.judgeUsed).toBe(true);
    expect(vetoed.reasons.join(" ")).toContain("unsafe path");
    policy.close();
  });

  it("fails closed on post-check throw and reports observed digest", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({ policy, workspaceRoot: workspace });
    const proposal = createProposal({
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt" },
    });
    const throwing: VerifiableTool = {
      ...readTool,
      postVerify() {
        throw new Error("post exploded");
      },
    };
    const result = await verifier.postCheck(proposal, throwing, "ok", {
      sessionId: "s1",
      agentId: "primary",
      origin: "operator",
    });
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("post exploded");
    expect(result.evidenceSha256).toHaveLength(64);
    policy.close();
  });
});
