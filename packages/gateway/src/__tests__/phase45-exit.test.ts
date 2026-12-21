import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

const BASELINE_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary.
`;

const CANDIDATE_SKILL = `---
name: foo
description: Draft a short summary from workspace notes.
---

Read the notes and write a concise summary with dated headings.
`;

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      }
    });
  }

  static connect(port: number, token: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
    return new Promise((resolve, reject) => {
      ws.once("open", () => resolve(new TestClient(ws)));
      ws.once("error", reject);
    });
  }

  rpc(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

function postCheckFailProvider(): LlmProvider {
  return {
    id: "mock",
    async complete(req) {
      const last = req.messages[req.messages.length - 1];
      if (last?.role === "tool") {
        return { content: "wrote invalid json", toolCalls: [] };
      }
      return {
        content: "",
        toolCalls: [
          {
            id: "bad-json",
            name: "fs_write",
            arguments: { path: "broken.json", content: "{not json" },
          },
        ],
      };
    },
  };
}

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

let workspace: string;
let handle: GatewayHandle;
let client: TestClient | null = null;

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase45-exit-"));
  fs.mkdirSync(path.join(workspace, "skills", "foo"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), BASELINE_SKILL, "utf8");
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider: postCheckFailProvider(),
    model: "mock-model",
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port, TOKEN);
});

afterEach(async () => {
  client?.close();
  client = null;
  await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("Phase 4.5 exit: Demo D5 recursive improvement", () => {
  it("records hash-bound evidence, probes in isolation, shadows a promotion, and auto-rolls back", async () => {
    const rpc = client!;
    await rpc.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await rpc.rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "allow",
    });

    await rpc.rpc("agent.prompt", { sessionId: "d5-exit", prompt: "write invalid json" });
    await rpc.rpc("agent.prompt", { sessionId: "d5-exit", prompt: "write invalid json" });
    const listed = await rpc.rpc("evidence.list", {
      sessionId: "d5-exit",
      source: "post_check_fail",
    });
    expect(listed.error).toBeUndefined();
    const evidenceRows = (
      listed.result as {
        evidence: Array<{
          record: {
            evidenceId: string;
            evidenceSha256: string;
            untrustedData: boolean;
            failureClass?: string;
          };
          integrity: { ok: boolean };
        }>;
      }
    ).evidence;
    expect(evidenceRows.length).toBeGreaterThanOrEqual(1);
    const evidence = evidenceRows[0]!;
    expect(evidence.record.untrustedData).toBe(true);
    expect(evidence.record.evidenceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(evidence.integrity.ok).toBe(true);

    const recorded = await rpc.rpc("improve.lessons.record", {
      scope: "skill",
      failureClass: "bad_input",
      title: "Validate JSON artifacts after write",
      pattern: "POST_CHECK_FAIL malformed json",
      guidance: "Re-read the artifact and confirm it parses as JSON before continuing.",
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: evidence.record.evidenceSha256,
        },
      ],
    });
    expect(recorded.error).toBeUndefined();
    const lesson = (
      recorded.result as {
        lesson: { lessonId: string; suggestOnly: boolean; evidenceRefs: Array<{ evidenceSha256: string }> };
      }
    ).lesson;
    expect(lesson.suggestOnly).toBe(true);
    expect(lesson.evidenceRefs[0]?.evidenceSha256).toBe(evidence.record.evidenceSha256);

    const thin = await rpc.rpc("improve.lessons.record", {
      scope: "skill",
      failureClass: "bad_input",
      title: "Validate JSON artifacts after write",
      pattern: "POST_CHECK_FAIL malformed json",
      guidance: "Re-read the artifact and confirm it parses as JSON before continuing.",
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: "c".repeat(64),
        },
      ],
    });
    expect(thin.error?.message).toContain("THIN_EVIDENCE");

    const settingsPath = path.join(workspace, "settings.json");
    const settingsBefore = sha256File(settingsPath);
    const skillPath = path.join(workspace, "skills", "foo", "SKILL.md");

    const protectedPropose = await rpc.rpc("improve.candidates.propose", {
      targetKind: "prompt_text",
      targetPath: "packages/verify/src/verifier.ts",
      candidateContent: "Do not edit verifier source.\n",
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: evidence.record.evidenceSha256,
        },
      ],
    });
    expect(protectedPropose.error?.message).toMatch(/PROTECTED_TARGET|OUT_OF_SCOPE/);

    const proposed = await rpc.rpc("improve.candidates.propose", {
      targetKind: "skill",
      targetPath: "skills/foo/SKILL.md",
      candidateContent: CANDIDATE_SKILL,
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: evidence.record.evidenceSha256,
        },
      ],
      lessonIds: [lesson.lessonId],
    });
    expect(proposed.error).toBeUndefined();
    const candidateId = (proposed.result as { candidate: { candidateId: string } }).candidate
      .candidateId;

    const probed = await rpc.rpc("improve.candidates.probe", {
      candidateId,
      isolation: "sandbox-copy",
      fixtures: [
        {
          id: "skill-present",
          description: "skill file remains present",
          command: "test -f skills/foo/SKILL.md",
        },
      ],
    });
    expect(probed.error).toBeUndefined();
    const probe = (
      probed.result as {
        candidate: { status: string };
        probe: { status: string; regressions: number; isolation: string; totalFixtures: number };
      }
    ).probe;
    expect(probe.status).toBe("passed");
    expect(probe.regressions).toBe(0);
    expect(probe.isolation).toBe("sandbox-copy");
    expect(fs.readFileSync(skillPath, "utf8")).toBe(BASELINE_SKILL);
    expect(sha256File(settingsPath)).toBe(settingsBefore);

    const viewed = await rpc.rpc("improve.candidates.get", { candidateId });
    expect(viewed.error).toBeUndefined();
    const view = viewed.result as {
      diffPreview: string;
      gates: { fixtureCount: number; regressions: number; verifyStatus: string };
    };
    expect(view.diffPreview).toContain("dated headings");
    expect(view.gates.regressions).toBe(0);
    expect(view.gates.fixtureCount).toBeGreaterThan(0);

    const modelPromote = await rpc.rpc("improve.promotions.promote", {
      candidateId,
      approvedBy: "model",
    });
    expect(modelPromote.error).toBeDefined();

    const promoted = await rpc.rpc("improve.promotions.promote", {
      candidateId,
      approvedBy: "operator",
      requiredShadowRuns: 2,
    });
    expect(promoted.error).toBeUndefined();
    const shadow = (promoted.result as { promotion: { promotionId: string; status: string } })
      .promotion;
    expect(shadow.status).toBe("shadow");
    expect(fs.readFileSync(skillPath, "utf8")).toBe(CANDIDATE_SKILL);

    const promotionView = await rpc.rpc("improve.promotions.get", {
      promotionId: shadow.promotionId,
    });
    expect(
      (promotionView.result as { gates: { verifyStatus: string } }).gates.verifyStatus
    ).toBe("VERIFY_PASS");

    const outcome = await rpc.rpc("improve.promotions.recordOutcome", {
      promotionId: shadow.promotionId,
      passed: false,
      reason: "injected shadow regression",
    });
    expect(outcome.error).toBeUndefined();
    expect((outcome.result as { promotion: { status: string } }).promotion.status).toBe(
      "rolled_back"
    );
    expect(fs.readFileSync(skillPath, "utf8")).toBe(BASELINE_SKILL);

    const audit = await rpc.rpc("audit.tail", { limit: 160 });
    const codes = (
      audit.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toContain("LESSON_RECORDED");
    expect(codes).toContain("IMPROVE_CANDIDATE_PROBED");
    expect(codes).toContain("IMPROVE_PROMOTED_SHADOW");
    expect(codes).toContain("IMPROVE_AUTO_ROLLBACK");

    const verify = await rpc.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });
});
