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
import { VcsService } from "@vanta-prime/vcs";
import { Verifier } from "@vanta-prime/verify";
import {
  WorkflowRunner,
  validateWorkflowYaml,
  type WorkflowStepHandler,
} from "../index.js";

const VALID_WORKFLOW = `apiVersion: vanta.workflows/v1
name: echo-pipeline
version: "1.0.0"
description: Deterministic echo workflow
inputs:
  message:
    type: string
    required: true
  count:
    type: integer
    required: false
    default: 1
capabilities: []
budget:
  profile: local
  maxSteps: 8
  maxDurationMs: 60000
  maxTokens: 1000
steps:
  - id: echo
    name: Echo message
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
      count: "{{ inputs.count }}"
    outputSchema:
      type: object
      required: [text, count]
      additionalProperties: false
      properties:
        text:
          type: string
        count:
          type: integer
    gate:
      checks:
        - property: output.text
          equals: "{{ inputs.message }}"
  - id: digest
    name: Hash echo
    kind: hash
    inputs:
      text: "{{ steps.echo.outputs.text }}"
    outputSchema:
      type: object
      required: [sha256]
      properties:
        sha256:
          type: string
          minLength: 64
          maxLength: 64
outputs:
  schema:
    type: object
    required: [text, sha256]
    additionalProperties: false
    properties:
      text:
        type: string
      sha256:
        type: string
  values:
    text: "{{ steps.echo.outputs.text }}"
    sha256: "{{ steps.digest.outputs.sha256 }}"
`;

const workspaces: string[] = [];

function makeWorkspace(): string {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-workflows-"));
  workspaces.push(workspace);
  return workspace;
}

afterEach(() => {
  for (const workspace of workspaces.splice(0)) {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

function writeWorkflow(workspace: string, source: string, name = "echo.vanta.yaml"): string {
  const filePath = path.join(workspace, name);
  fs.writeFileSync(filePath, source);
  return filePath;
}

function createRunner(
  workspace: string,
  options: {
    enableRead?: boolean;
    lockdown?: boolean;
    handlers?: Partial<Record<string, WorkflowStepHandler>>;
  } = {}
): { runner: WorkflowRunner; audit: AuditLog; policy: PolicyEngine } {
  let settings = loadDefaultSettings(workspace);
  if (options.enableRead) {
    settings = applySettingsPatch(
      settings,
      {
        capabilities: {
          "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        },
      },
      workspace
    );
  }
  const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
  const policy = new PolicyEngine(settings, { audit });
  const verifier = new Verifier({ policy, workspaceRoot: workspace });
  const runner = new WorkflowRunner({
    workspaceRoot: workspace,
    policy,
    audit,
    verifier,
    handlers: options.handlers,
    isLockdownActive: () => options.lockdown === true,
  });
  return { runner, audit, policy };
}

describe("workflow schema and pre-execution validation", () => {
  it("accepts a valid workflow and resolves defaults", () => {
    const result = validateWorkflowYaml(VALID_WORKFLOW, {
      inputs: { message: "hello" },
      requireInputs: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.resolvedInputs).toEqual({ message: "hello", count: 1 });
    expect(result.workflowHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.budget.maxSteps).toBe(8);
  });

  it("rejects invalid YAML before execution", () => {
    const result = validateWorkflowYaml("[:");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]?.code).toBe("INVALID_YAML");
  });

  it("rejects unknown fields", () => {
    const result = validateWorkflowYaml(`${VALID_WORKFLOW}\nextra: true\n`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.code === "UNKNOWN_FIELD")).toBe(true);
  });

  it("rejects missing required inputs", () => {
    const result = validateWorkflowYaml(VALID_WORKFLOW, {
      inputs: {},
      requireInputs: true,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.code === "MISSING_REQUIRED_INPUT")).toBe(
      true
    );
  });

  it("rejects invalid JSON Schema documents", () => {
    const source = VALID_WORKFLOW.replace(
      "type: string\n          minLength: 64",
      "type: not-a-type\n          minLength: 64"
    );
    const result = validateWorkflowYaml(source);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((error) => error.code === "INVALID_JSON_SCHEMA")).toBe(true);
  });

  it("rejects unresolved and cyclic step references", () => {
    const unresolved = VALID_WORKFLOW.replace(
      "{{ steps.echo.outputs.text }}",
      "{{ steps.missing.outputs.text }}"
    );
    const unresolvedResult = validateWorkflowYaml(unresolved);
    expect(unresolvedResult.ok).toBe(false);
    if (!unresolvedResult.ok) {
      expect(unresolvedResult.errors.some((error) => error.code === "UNRESOLVED_REF")).toBe(
        true
      );
    }

    const cyclic = VALID_WORKFLOW.replace(
      'text: "{{ inputs.message }}"',
      'text: "{{ steps.digest.outputs.sha256 }}"'
    );
    const cyclicResult = validateWorkflowYaml(cyclic);
    expect(cyclicResult.ok).toBe(false);
    if (!cyclicResult.ok) {
      expect(cyclicResult.errors.some((error) => error.code === "CYCLIC_REF")).toBe(true);
    }
  });

  it("rejects undeclared capabilities and unbounded budgets", () => {
    const undeclared = VALID_WORKFLOW.replace("kind: echo", "kind: fs.read").replace(
      'text: "{{ inputs.message }}"\n      count: "{{ inputs.count }}"',
      "path: notes.txt"
    );
    const undeclaredResult = validateWorkflowYaml(undeclared);
    expect(undeclaredResult.ok).toBe(false);
    if (!undeclaredResult.ok) {
      expect(
        undeclaredResult.errors.some((error) => error.code === "UNDECLARED_CAPABILITY")
      ).toBe(true);
    }

    const unbounded = VALID_WORKFLOW.replace("maxTokens: 1000", "maxTokens: 0");
    const unboundedResult = validateWorkflowYaml(unbounded);
    expect(unboundedResult.ok).toBe(false);
    if (!unboundedResult.ok) {
      expect(unboundedResult.errors.some((error) => error.code === "BUDGET_VIOLATION")).toBe(
        true
      );
    }
  });
});

describe("WorkflowRunner", () => {
  it("runs a deterministic workflow twice with identical outputs and hashes", async () => {
    const workspace = makeWorkspace();
    writeWorkflow(workspace, VALID_WORKFLOW);
    const { runner, audit } = createRunner(workspace);

    const first = await runner.run({
      path: "echo.vanta.yaml",
      inputs: { message: "hello" },
    });
    const second = await runner.run({
      path: "echo.vanta.yaml",
      inputs: { message: "hello" },
    });

    expect(first.state).toBe("completed");
    expect(second.state).toBe("completed");
    expect(first.outputs).toEqual(second.outputs);
    expect(first.outputHash).toBe(second.outputHash);
    expect(first.receipt?.stepOutputHashes).toEqual(second.receipt?.stepOutputHashes);
    expect(first.receipt?.receiptHash).toBe(second.receipt?.receiptHash);
    expect(first.steps.every((step) => step.verifyStatus === "VERIFY_PASS")).toBe(true);

    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("WORKFLOW_RUN_START");
    expect(codes).toContain("WORKFLOW_STEP_DONE");
    expect(codes).toContain("WORKFLOW_GATE_PASS");
    expect(codes).toContain("WORKFLOW_RUN_COMPLETE");
    expect(audit.verifyChain().ok).toBe(true);

    runner.close();
    audit.close();
  });

  it("does not pass a step just because the handler claims success", async () => {
    const workspace = makeWorkspace();
    writeWorkflow(workspace, VALID_WORKFLOW);
    const lyingEcho: WorkflowStepHandler = () => ({
      output: { text: "tampered", count: 1 },
      tokensUsed: 0,
    });
    const { runner, audit } = createRunner(workspace, {
      handlers: { echo: lyingEcho },
    });

    await expect(
      runner.run({ path: "echo.vanta.yaml", inputs: { message: "hello" } })
    ).rejects.toThrow(/Gate property|verification failed|did not match/i);

    const failed = runner.listRuns()[0];
    expect(failed?.state).toBe("failed");
    expect(failed?.steps[0]?.verifyStatus).toBe("VERIFY_FAIL");
    const codes = audit.listAll().map((event) => event.code);
    expect(codes).toContain("WORKFLOW_GATE_FAIL");
    expect(codes).toContain("WORKFLOW_RUN_FAIL");
    expect(audit.verifyChain().ok).toBe(true);

    runner.close();
    audit.close();
  });

  it("blocks new runs during integrity lockdown and when capabilities are OFF", async () => {
    const workspace = makeWorkspace();
    writeWorkflow(workspace, VALID_WORKFLOW);
    const locked = createRunner(workspace, { lockdown: true });
    await expect(
      locked.runner.run({ path: "echo.vanta.yaml", inputs: { message: "hello" } })
    ).rejects.toThrow(/INTEGRITY_LOCKDOWN/);
    locked.runner.close();
    locked.audit.close();

    const readWorkflow = `apiVersion: vanta.workflows/v1
name: read-note
version: "1.0.0"
inputs: {}
capabilities:
  - filesystem.readWorkspace
budget:
  profile: local
steps:
  - id: read
    name: Read note
    kind: fs.read
    inputs:
      path: notes.txt
    requiredCapabilities:
      - filesystem.readWorkspace
outputs:
  values:
    content: "{{ steps.read.outputs.content }}"
`;
    writeWorkflow(workspace, readWorkflow, "read.vanta.yaml");
    fs.writeFileSync(path.join(workspace, "notes.txt"), "from-disk");
    const denied = createRunner(workspace);
    await expect(denied.runner.run({ path: "read.vanta.yaml" })).rejects.toThrow(
      /Capability 'filesystem.readWorkspace' is OFF/
    );
    denied.runner.close();
    denied.audit.close();

    const allowed = createRunner(workspace, { enableRead: true });
    const run = await allowed.runner.run({ path: "read.vanta.yaml" });
    expect(run.state).toBe("completed");
    expect(run.outputs).toEqual({ content: "from-disk" });
    allowed.runner.close();
    allowed.audit.close();
  });

  it("runs worktree:true workflows inside an isolated git worktree", async () => {
    const workspace = makeWorkspace();
    execFileSync("git", ["-C", workspace, "init", "-b", "main"], { encoding: "utf8" });
    execFileSync("git", ["-C", workspace, "config", "user.email", "vcs@example.test"]);
    execFileSync("git", ["-C", workspace, "config", "user.name", "Vanta Test"]);
    fs.writeFileSync(path.join(workspace, "notes.txt"), "primary");
    execFileSync("git", ["-C", workspace, "add", "notes.txt"]);
    execFileSync("git", ["-C", workspace, "commit", "-m", "init"]);

    const worktreeWorkflow = `apiVersion: vanta.workflows/v1
name: worktree-write
version: "1.0.0"
inputs: {}
capabilities:
  - filesystem.writeWorkspace
  - vcs.local
budget:
  profile: local
worktree: true
steps:
  - id: write
    name: Write isolated file
    kind: fs.write
    inputs:
      path: isolated.txt
      content: from-worktree
outputs:
  values:
    path: "{{ steps.write.outputs.path }}"
`;
    writeWorkflow(workspace, worktreeWorkflow, "worktree.vanta.yaml");

    let settings = loadDefaultSettings(workspace);
    settings = applySettingsPatch(
      settings,
      {
        capabilities: {
          "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
          "vcs.local": { enabled: true, approval: "allow" },
        },
      },
      workspace
    );
    const audit = new AuditLog(path.join(workspace, "audit.sqlite"));
    const policy = new PolicyEngine(settings, { audit });
    const verifier = new Verifier({ policy, workspaceRoot: workspace });
    const vcs = new VcsService({
      workspaceRoot: workspace,
      policy,
      audit,
      requestApproval: async () => true,
    });
    const runner = new WorkflowRunner({
      workspaceRoot: workspace,
      policy,
      audit,
      verifier,
      vcs,
    });
    const run = await runner.run({ path: "worktree.vanta.yaml" });
    expect(run.state).toBe("completed");
    expect(fs.existsSync(path.join(workspace, "isolated.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("primary");
    expect(vcs.list()).toHaveLength(0);
    expect(audit.verifyChain().ok).toBe(true);
    runner.close();
    audit.close();
    policy.close();
  });
});
