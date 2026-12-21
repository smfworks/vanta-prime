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
  FallbackTracker,
  Verifier,
  classifyFailure,
  fallbackDirective,
  sha256Hex,
  type FailureClass,
} from "../index.js";

let workspace: string;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-failure-"));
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
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
      },
    },
    workspace
  );
  return new PolicyEngine(settings);
}

const SKILL_OK = `---
name: demo-skill
description: Demo skill used by post-check tests.
---

Follow the documented steps.
`;

describe("classifyFailure", () => {
  it("classifies policy deny, approval denial, lockdown, and protected paths as permission_denied", () => {
    expect(
      classifyFailure({ code: "CAPABILITY_DISABLED", reason: "Capability is OFF" })
    ).toBe("permission_denied");
    expect(
      classifyFailure({ code: "APPROVAL_DENIED", reason: "Operator denied approval" })
    ).toBe("permission_denied");
    expect(
      classifyFailure({ code: "APPROVAL_REQUIRED", reason: "Operator approval required" })
    ).toBe("permission_denied");
    expect(
      classifyFailure({ code: "INTEGRITY_LOCKDOWN", reason: "Integrity lockdown is active" })
    ).toBe("permission_denied");
    expect(
      classifyFailure({
        code: "PATH_TRAVERSAL_BLOCKED",
        reason: "Access to protected control path 'evidence/x.json' is blocked.",
      })
    ).toBe("permission_denied");
    expect(
      classifyFailure({
        status: "VERIFY_FAIL",
        reasons: ["Policy re-check blocked the proposal."],
      })
    ).toBe("permission_denied");
  });

  it("classifies unknown tools and undeclared capabilities as missing_capability", () => {
    expect(classifyFailure({ message: "Unknown tool: ghost_tool" })).toBe(
      "missing_capability"
    );
    expect(
      classifyFailure({
        code: "UNDECLARED_CAPABILITY",
        reason: "Plugin permission undeclared",
      })
    ).toBe("missing_capability");
    expect(
      classifyFailure({
        reason: "Required capability is undeclared for this tool",
      })
    ).toBe("missing_capability");
  });

  it("classifies timeouts, abort errors, and deadlines as timeout", () => {
    expect(classifyFailure({ exitCode: 124 })).toBe("timeout");
    expect(classifyFailure({ timedOut: true })).toBe("timeout");
    expect(classifyFailure({ name: "AbortError", message: "This operation was aborted" })).toBe(
      "timeout"
    );
    expect(classifyFailure({ code: "DEADLINE_EXCEEDED", reason: "Turn deadline exceeded" })).toBe(
      "timeout"
    );
  });

  it("classifies unread artifacts and failed post-checks as unread_output", () => {
    expect(
      classifyFailure({
        unreadOutput: true,
        reason: "Written artifact was not re-read from disk",
      })
    ).toBe("unread_output");
    expect(
      classifyFailure({
        status: "POST_CHECK_FAIL",
        unreadOutput: true,
        reason: "Artifact missing after write",
      })
    ).toBe("unread_output");
  });

  it("classifies invalid arguments, schema, syntax, and validation errors as bad_input", () => {
    expect(
      classifyFailure({
        reason: "Argument 'path' must be a non-empty string.",
      })
    ).toBe("bad_input");
    expect(
      classifyFailure({
        status: "VERIFY_FAIL",
        reasons: ["path must be a non-empty string"],
      })
    ).toBe("bad_input");
    expect(
      classifyFailure({
        status: "POST_CHECK_FAIL",
        reason: "JSON parse failed: Unexpected token",
      })
    ).toBe("bad_input");
    expect(classifyFailure({ exitCode: 2, reason: "syntax error near unexpected token" })).toBe(
      "bad_input"
    );
  });
});

describe("fallbackDirective", () => {
  const cases: Array<{
    failureClass: FailureClass;
    retryable: boolean;
    maxFallbacks: number;
    action: ReturnType<typeof fallbackDirective>["action"];
  }> = [
    {
      failureClass: "permission_denied",
      retryable: false,
      maxFallbacks: 0,
      action: "stop_and_surface",
    },
    {
      failureClass: "missing_capability",
      retryable: false,
      maxFallbacks: 0,
      action: "stop_and_surface",
    },
    {
      failureClass: "timeout",
      retryable: true,
      maxFallbacks: 1,
      action: "tighten_scope_and_retry_once",
    },
    {
      failureClass: "unread_output",
      retryable: true,
      maxFallbacks: 1,
      action: "reopen_and_verify_once",
    },
    {
      failureClass: "bad_input",
      retryable: true,
      maxFallbacks: 1,
      action: "validate_and_retry_once",
    },
  ];

  it("always sets mayWidenCapability to false and bounds retries", () => {
    for (const expected of cases) {
      const directive = fallbackDirective(expected.failureClass);
      expect(directive.failureClass).toBe(expected.failureClass);
      expect(directive.retryable).toBe(expected.retryable);
      expect(directive.maxFallbacks).toBe(expected.maxFallbacks);
      expect(directive.action).toBe(expected.action);
      expect(directive.mayWidenCapability).toBe(false);
      expect(directive.stopCondition.length).toBeGreaterThan(0);
    }
  });

  it("never marks permission_denied or missing_capability as retryable", () => {
    for (const failureClass of ["permission_denied", "missing_capability"] as const) {
      const directive = fallbackDirective(failureClass);
      expect(directive.retryable).toBe(false);
      expect(directive.maxFallbacks).toBe(0);
      expect(directive.mayWidenCapability).toBe(false);
      expect(directive.action).toBe("stop_and_surface");
    }
  });
});

describe("FallbackTracker", () => {
  it("allows at most one bounded fallback for retryable classes", () => {
    const tracker = new FallbackTracker("session-1");
    for (const failureClass of ["bad_input", "timeout", "unread_output"] as const) {
      const first = tracker.consume({
        toolName: "fs_write",
        targetKey: "notes.json",
        failureClass,
      });
      expect(first.allowed).toBe(true);
      expect(first.attempts).toBe(1);
      const second = tracker.consume({
        toolName: "fs_write",
        targetKey: "notes.json",
        failureClass,
      });
      expect(second.allowed).toBe(false);
      expect(second.attempts).toBe(1);
      expect(second.stopCondition).toBe(fallbackDirective(failureClass).stopCondition);
    }
  });

  it("refuses every fallback for permission_denied and missing_capability", () => {
    const tracker = new FallbackTracker("session-2");
    for (const failureClass of ["permission_denied", "missing_capability"] as const) {
      const decision = tracker.consume({
        toolName: "fs_write",
        targetKey: "secret.txt",
        failureClass,
      });
      expect(decision.allowed).toBe(false);
      expect(decision.attempts).toBe(0);
      expect(decision.directive.retryable).toBe(false);
      expect(decision.directive.maxFallbacks).toBe(0);
      expect(decision.directive.mayWidenCapability).toBe(false);
    }
  });
});

describe("Verifier.postCheck artifacts", () => {
  it("passes a valid file, JSON, and SKILL.md with a real artifactSha256", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({
      policy,
      workspaceRoot: workspace,
      skillValidator: (raw) => {
        if (!raw.includes("name: demo-skill") || !raw.includes("description:")) {
          return { ok: false, errors: ["Invalid SKILL.md frontmatter"] };
        }
        return { ok: true };
      },
    });

    fs.writeFileSync(path.join(workspace, "notes.md"), "hello artifact\n");
    const text = await verifier.postCheck({
      path: "notes.md",
      sessionId: "s-post",
      agentId: "primary",
      toolName: "fs_write",
    });
    expect(text.ok).toBe(true);
    expect(text.status).toBe("POST_CHECK_PASS");
    expect(text.artifactSha256).toBe(sha256Hex("hello artifact\n"));
    expect(text.checks.some((item) => item.name === "exists" && item.passed)).toBe(true);

    fs.writeFileSync(path.join(workspace, "data.json"), '{"ok":true}\n');
    const json = await verifier.postCheck({
      path: "data.json",
      sessionId: "s-post",
      agentId: "primary",
      toolName: "fs_write",
    });
    expect(json.ok).toBe(true);
    expect(json.status).toBe("POST_CHECK_PASS");
    expect(json.artifactSha256).toHaveLength(64);

    fs.mkdirSync(path.join(workspace, "skills", "demo-skill"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "skills", "demo-skill", "SKILL.md"), SKILL_OK);
    const skill = await verifier.postCheck({
      path: "skills/demo-skill/SKILL.md",
      sessionId: "s-post",
      agentId: "primary",
      toolName: "skill_write",
    });
    expect(skill.ok).toBe(true);
    expect(skill.status).toBe("POST_CHECK_PASS");

    const events = policy.getAuditLog().tail(20);
    expect(events.some((event) => event.code === "POST_CHECK_PASS")).toBe(true);
    expect(policy.getAuditLog().verifyChain()).toMatchObject({ ok: true });
    policy.close();
  });

  it("fails closed on missing file, malformed JSON, invalid SKILL.md, citation miss, and hash mismatch", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({
      policy,
      workspaceRoot: workspace,
      skillValidator: () => ({ ok: false, errors: ["frontmatter missing"] }),
    });

    const missing = await verifier.postCheck({
      path: "missing.txt",
      sessionId: "s-fail",
      agentId: "primary",
      toolName: "fs_write",
    });
    expect(missing.ok).toBe(false);
    expect(missing.status).toBe("POST_CHECK_FAIL");
    expect(missing.failureClass).toBe("unread_output");

    fs.writeFileSync(path.join(workspace, "broken.json"), "{not json");
    const malformed = await verifier.postCheck({
      path: "broken.json",
      sessionId: "s-fail",
      agentId: "primary",
      toolName: "fs_write",
    });
    expect(malformed.ok).toBe(false);
    expect(malformed.status).toBe("POST_CHECK_FAIL");
    expect(malformed.failureClass).toBe("bad_input");

    fs.mkdirSync(path.join(workspace, "skills", "bad-skill"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "skills", "bad-skill", "SKILL.md"), "no frontmatter\n");
    const skill = await verifier.postCheck({
      path: "skills/bad-skill/SKILL.md",
      sessionId: "s-fail",
      agentId: "primary",
      toolName: "skill_write",
    });
    expect(skill.ok).toBe(false);
    expect(skill.failureClass).toBe("bad_input");

    fs.writeFileSync(path.join(workspace, "cited.md"), "A claim without a citation marker.\n");
    const citation = await verifier.postCheck({
      path: "cited.md",
      sessionId: "s-fail",
      agentId: "primary",
      toolName: "fs_write",
      checks: ["exists", "nonEmpty", "citationCheck"],
    });
    expect(citation.ok).toBe(false);
    expect(citation.status).toBe("POST_CHECK_FAIL");

    fs.writeFileSync(path.join(workspace, "hash.txt"), "payload\n");
    const mismatch = await verifier.postCheck({
      path: "hash.txt",
      sessionId: "s-fail",
      agentId: "primary",
      toolName: "fs_write",
      expectedSha256: "0".repeat(64),
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.failureClass).toBe("unread_output");

    const events = policy.getAuditLog().tail(30);
    expect(events.some((event) => event.code === "POST_CHECK_FAIL")).toBe(true);
    expect(
      events.some(
        (event) =>
          event.code === "POST_CHECK_FAIL" &&
          (event.reason ?? "").includes("failureClass=")
      )
    ).toBe(true);
    expect(policy.getAuditLog().verifyChain()).toMatchObject({ ok: true });
    policy.close();
  });

  it("keeps the existing tool postCheck signature working", async () => {
    const policy = makePolicy();
    const verifier = new Verifier({ policy, workspaceRoot: workspace });
    const proposal = {
      id: "p1",
      sessionId: "s1",
      origin: "operator",
      toolName: "fs_read",
      args: { path: "notes.txt" },
      argsSha256: "a".repeat(64),
      createdAt: new Date().toISOString(),
    };
    const result = await verifier.postCheck(
      proposal,
      {
        name: "fs_read",
        postVerify() {
          return { passed: true };
        },
      },
      "ok",
      {
        sessionId: "s1",
        agentId: "primary",
        origin: "operator",
      }
    );
    expect(result.passed).toBe(true);
    expect(result.evidenceSha256).toHaveLength(64);
    policy.close();
  });
});
