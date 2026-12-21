import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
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
  method?: string;
  params?: Record<string, unknown>;
}

class TestClient {
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();
  public events: RpcResponse[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse;
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      } else if (typeof msg.method === "string") {
        this.events.push(msg);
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

interface EvidenceRow {
  record: {
    evidenceId: string;
    evidenceSha256: string;
    source: string;
  };
  integrity: { ok: boolean };
}

interface CandidateRow {
  candidateId: string;
  status: string;
  targetPath: string;
  probeId?: string;
}

interface PromotionRow {
  promotionId: string;
  candidateId: string;
  probeId: string;
  status: string;
  prePromotionSnapshotId: string;
  promotedSha256: string;
  approvedBy?: string;
}

let workspace: string;
let handle: GatewayHandle;
let clients: TestClient[] = [];

async function start(provider?: LlmProvider): Promise<void> {
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    provider,
    model: provider ? "mock-model" : undefined,
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
  });
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-promotions-"));
  fs.mkdirSync(path.join(workspace, "skills", "foo"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), BASELINE_SKILL, "utf8");
  clients = [];
  await start();
});

afterEach(async () => {
  for (const client of clients) client.close();
  await handle.close();
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(handle.port, TOKEN);
  clients.push(client);
  return client;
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

async function seedPostCheckEvidence(client: TestClient, sessionId: string): Promise<EvidenceRow> {
  await client.rpc("settings.setCapability", {
    key: "filesystem.writeWorkspace",
    enabled: true,
    approval: "allow",
  });
  await client.rpc("agent.prompt", {
    sessionId,
    prompt: "write invalid json",
  });
  const listed = await client.rpc("evidence.list", {
    sessionId,
    source: "post_check_fail",
  });
  const rows = (listed.result as { evidence: EvidenceRow[] }).evidence;
  const postFail = rows.find((row) => row.record.source === "post_check_fail") ?? rows[0];
  if (!postFail) throw new Error("Expected a post-check evidence record.");
  return postFail;
}

async function proposeAndProbe(client: TestClient, evidence: EvidenceRow): Promise<CandidateRow> {
  const proposed = await client.rpc("improve.candidates.propose", {
    targetKind: "skill",
    targetPath: "skills/foo/SKILL.md",
    candidateContent: CANDIDATE_SKILL,
    evidenceRefs: [
      {
        evidenceId: evidence.record.evidenceId,
        evidenceSha256: evidence.record.evidenceSha256,
      },
    ],
  });
  expect(proposed.error).toBeUndefined();
  const candidate = (proposed.result as { candidate: CandidateRow }).candidate;
  expect(candidate.status).toBe("validated");

  const probed = await client.rpc("improve.candidates.probe", {
    candidateId: candidate.candidateId,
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
  const probedCandidate = (probed.result as { candidate: CandidateRow }).candidate;
  expect(probedCandidate.status).toBe("probed");
  expect(probedCandidate.probeId).toMatch(/^prb_[a-f0-9]{12}$/);
  return probedCandidate;
}

describe("gateway improve promotions", () => {
  it("promotes into shadow, auto-rolls back a regression, and restores the trusted baseline", async () => {
    await handle.close();
    await start(postCheckFailProvider());
    const client = await connect();
    const evidence = await seedPostCheckEvidence(client, "promotion-loop");
    await client.rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "allow",
    });
    const candidate = await proposeAndProbe(client, evidence);
    expect(fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8")).toBe(
      BASELINE_SKILL
    );

    const promoted = await client.rpc("improve.promotions.promote", {
      candidateId: candidate.candidateId,
      approvedBy: "operator",
      requiredShadowRuns: 2,
    });
    expect(promoted.error).toBeUndefined();
    const shadow = (promoted.result as { promotion: PromotionRow }).promotion;
    expect(shadow.status).toBe("shadow");
    expect(shadow.prePromotionSnapshotId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8")).toBe(
      CANDIDATE_SKILL
    );
    expect(
      client.events.some(
        (event) =>
          event.method === "event" && event.params?.event === "improve.promotion.updated"
      )
    ).toBe(true);

    const outcome = await client.rpc("improve.promotions.recordOutcome", {
      promotionId: shadow.promotionId,
      passed: false,
      reason: "injected shadow regression",
    });
    expect(outcome.error).toBeUndefined();
    expect((outcome.result as { promotion: PromotionRow }).promotion.status).toBe("rolled_back");
    expect(fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8")).toBe(
      BASELINE_SKILL
    );

    const audit = await client.rpc("audit.tail", { limit: 120 });
    const codes = (
      audit.result as { events: Array<{ code?: string }> }
    ).events.map((event) => event.code);
    expect(codes).toContain("IMPROVE_PROMOTED_SHADOW");
    expect(codes).toContain("IMPROVE_AUTO_ROLLBACK");

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("blocks improve.promotions.promote during integrity lockdown", async () => {
    await handle.close();
    await start(postCheckFailProvider());
    const client = await connect();
    const evidence = await seedPostCheckEvidence(client, "promotion-lock");
    await client.rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "allow",
    });
    const candidate = await proposeAndProbe(client, evidence);

    const db = new Database(path.join(workspace, "vanta.db"));
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
    db.close();
    const checked = await client.rpc("integrity.check");
    expect((checked.result as { lockdown: { active: boolean } }).lockdown.active).toBe(true);

    const blocked = await client.rpc("improve.promotions.promote", {
      candidateId: candidate.candidateId,
      approvedBy: "operator",
    });
    expect(blocked.error?.message).toContain("INTEGRITY_LOCKDOWN");
    expect(fs.readFileSync(path.join(workspace, "skills", "foo", "SKILL.md"), "utf8")).toBe(
      BASELINE_SKILL
    );

    const listed = await client.rpc("improve.promotions.list");
    expect(listed.error).toBeUndefined();
  });
});
