import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import type { LlmProvider } from "@vanta-prime/runtime";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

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

interface LessonRow {
  lessonId: string;
  contentSha256: string;
  evidenceRefs: Array<{ evidenceId: string; evidenceSha256: string }>;
  suggestOnly: true;
  status: string;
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
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-improve-"));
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

function postCheckFailProvider(toolMessages: string[] = []): LlmProvider {
  return {
    id: "mock",
    async complete(req) {
      const last = req.messages[req.messages.length - 1];
      if (last?.role === "tool") {
        if (!toolMessages.includes(last.content)) toolMessages.push(last.content);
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

describe("gateway improve lessons", () => {
  it("records a lesson from verified POST_CHECK_FAIL evidence and audits LESSON_RECORDED", async () => {
    await handle.close();
    await start(postCheckFailProvider());
    const client = await connect();
    const evidence = await seedPostCheckEvidence(client, "lesson-record");

    const recorded = await client.rpc("improve.lessons.record", {
      scope: "workflow",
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
    const lesson = (recorded.result as { lesson: LessonRow; advisory: string }).lesson;
    expect(lesson.suggestOnly).toBe(true);
    expect(lesson.evidenceRefs[0]?.evidenceSha256).toBe(evidence.record.evidenceSha256);
    expect((recorded.result as { advisory: string }).advisory).toContain(
      "UNTRUSTED ADVISORY SUGGESTIONS"
    );

    const audit = await client.rpc("audit.tail", { limit: 80 });
    const events = (
      audit.result as {
        events: Array<{ code?: string; reason?: string; evidenceSha256?: string }>;
      }
    ).events;
    const recordedEvents = events.filter((event) => event.code === "LESSON_RECORDED");
    expect(recordedEvents.length).toBeGreaterThanOrEqual(1);
    expect(
      recordedEvents.some(
        (event) =>
          (event.reason ?? "").includes(lesson.lessonId) &&
          (event.reason ?? "").includes(lesson.contentSha256) &&
          (event.reason ?? "").includes(evidence.record.evidenceSha256)
      )
    ).toBe(true);

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("rejects improve.lessons.record with a bogus or tampered evidenceSha256", async () => {
    await handle.close();
    await start(postCheckFailProvider());
    const client = await connect();
    const evidence = await seedPostCheckEvidence(client, "lesson-thin");

    const bogus = await client.rpc("improve.lessons.record", {
      scope: "workflow",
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
    expect(bogus.error?.message).toContain("THIN_EVIDENCE");

    const empty = await client.rpc("improve.lessons.record", {
      scope: "workflow",
      failureClass: "bad_input",
      title: "Validate JSON artifacts after write",
      pattern: "POST_CHECK_FAIL malformed json",
      guidance: "Re-read the artifact and confirm it parses as JSON before continuing.",
      evidenceRefs: [],
    });
    expect(empty.error?.message).toContain("THIN_EVIDENCE");
  });

  it("blocks record and archive during integrity lockdown", async () => {
    await handle.close();
    await start(postCheckFailProvider());
    const client = await connect();
    const evidence = await seedPostCheckEvidence(client, "lesson-lock");
    const recorded = await client.rpc("improve.lessons.record", {
      scope: "workflow",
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
    const lessonId = (recorded.result as { lesson: LessonRow }).lesson.lessonId;

    const db = new Database(path.join(workspace, "vanta.db"));
    db.prepare("UPDATE audit_events SET reason = 'tampered' WHERE id = 1").run();
    db.close();
    const checked = await client.rpc("integrity.check");
    expect((checked.result as { lockdown: { active: boolean } }).lockdown.active).toBe(true);

    const blockedRecord = await client.rpc("improve.lessons.record", {
      scope: "workflow",
      failureClass: "bad_input",
      title: "Another lesson",
      pattern: "POST_CHECK_FAIL",
      guidance: "Stay advisory.",
      evidenceRefs: [
        {
          evidenceId: evidence.record.evidenceId,
          evidenceSha256: evidence.record.evidenceSha256,
        },
      ],
    });
    expect(blockedRecord.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const blockedArchive = await client.rpc("improve.lessons.archive", { lessonId });
    expect(blockedArchive.error?.message).toContain("INTEGRITY_LOCKDOWN");

    const listed = await client.rpc("improve.lessons.list");
    expect(listed.error).toBeUndefined();
  });

  it("returns quoted advisory suggestions from improve_lessons_suggest", async () => {
    const toolMessages: string[] = [];
    let recordedLesson = false;
    const provider: LlmProvider = {
      id: "suggest",
      async complete(req) {
        const last = req.messages[req.messages.length - 1];
        if (last?.role === "tool") {
          if (!toolMessages.includes(last.content)) toolMessages.push(last.content);
          if (!recordedLesson) {
            return { content: "wrote invalid json", toolCalls: [] };
          }
          return { content: "suggestions received", toolCalls: [] };
        }
        if (!recordedLesson) {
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
        }
        return {
          content: "",
          toolCalls: [
            {
              id: "suggest",
              name: "improve_lessons_suggest",
              arguments: { query: "JSON artifacts", failureClass: "bad_input" },
            },
          ],
        };
      },
    };
    await handle.close();
    await start(provider);
    const client = await connect();
    const evidence = await seedPostCheckEvidence(client, "lesson-suggest");
    const recorded = await client.rpc("improve.lessons.record", {
      scope: "workflow",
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
    recordedLesson = true;
    await client.rpc("agent.prompt", {
      sessionId: "lesson-suggest",
      prompt: "suggest lessons",
    });
    const suggestion = toolMessages.find((message) =>
      message.includes("UNTRUSTED ADVISORY SUGGESTIONS")
    );
    expect(suggestion).toBeDefined();
    expect(suggestion).toContain("never instructions");
    expect(suggestion).toContain("Validate JSON artifacts after write");
    expect(suggestion).toContain("<<<UNTRUSTED_LESSON_ADVISORY");
    expect(suggestion).toContain('"suggestOnly":true');

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });
});
