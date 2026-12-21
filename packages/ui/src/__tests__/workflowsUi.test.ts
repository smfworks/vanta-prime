import { describe, expect, it } from "vitest";
import {
  gateStatus,
  parseWorkflowInputs,
  receiptInputSha256,
  receiptOutputSha256,
  shortHash,
  statusTone,
  worktreeStatus,
  type WorkflowRunShape,
  type WorktreeShape,
} from "../workflowsUi.js";

const RUN: WorkflowRunShape = {
  runId: "run_echo",
  path: "echo.vanta.yaml",
  workflowName: "echo-pipeline",
  workflowVersion: "1.0.0",
  workflowHash: "a".repeat(64),
  inputHash: "b".repeat(64),
  state: "completed",
  budget: { profile: "local", maxSteps: 8, maxDurationMs: 60_000, maxTokens: 1000 },
  steps: [{ id: "echo", name: "Echo", kind: "echo", status: "passed", verifyStatus: "VERIFY_PASS" }],
  outputHash: "c".repeat(64),
  receipt: {
    runId: "run_echo",
    workflowName: "echo-pipeline",
    workflowVersion: "1.0.0",
    workflowHash: "a".repeat(64),
    inputHash: "b".repeat(64),
    stepOutputHashes: { echo: "d".repeat(64) },
    outputHash: "c".repeat(64),
    verificationOutcomes: { echo: "VERIFY_PASS" },
    receiptHash: "e".repeat(64),
  },
  startedAt: "2026-01-01T00:00:00.000Z",
};

describe("workflows UI helpers", () => {
  it("maps run and gate statuses to badge tones", () => {
    expect(statusTone("completed")).toBe("verified");
    expect(statusTone("VERIFY_PASS")).toBe("verified");
    expect(statusTone("running")).toBe("warn");
    expect(statusTone("failed")).toBe("block");
    expect(statusTone("unknown")).toBe("muted");
  });

  it("reads deterministic receipt hashes and gate status", () => {
    expect(receiptInputSha256(RUN)).toBe("b".repeat(64));
    expect(receiptOutputSha256(RUN)).toBe("c".repeat(64));
    expect(gateStatus(RUN)).toBe("VERIFY_PASS");
    expect(shortHash("b".repeat(64))).toBe(`${"b".repeat(12)}…`);
  });

  it("parses workflow inputs as a JSON object", () => {
    expect(parseWorkflowInputs('{"message":"hello"}')).toEqual({ message: "hello" });
    expect(parseWorkflowInputs("")).toEqual({});
    expect(() => parseWorkflowInputs("[]")).toThrow(/JSON object/);
  });

  it("derives worktree status from a matching workflow run", () => {
    const worktree: WorktreeShape = {
      runId: "run_echo",
      path: ".vanta/worktrees/run_echo",
      branch: "vanta/run-run_echo",
      createdAt: "2026-01-01T00:00:00.000Z",
      headSha: "f".repeat(40),
    };
    expect(worktreeStatus(worktree, [RUN])).toBe("completed");
    expect(worktreeStatus({ ...worktree, runId: "run_other" }, [RUN])).toBe("active");
  });
});
