import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LlmCompletionRequest, LlmProvider } from "@vanta-prime/runtime";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";
const SECRET = "configured-redaction-secret-value";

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
    sessionId: string;
    runId?: string;
    failureClass?: string;
    summary: string;
    untrustedData: true;
    trajectoryExcerpts: Array<{ content: string }>;
  };
  integrity: { ok: boolean; expected: string; actual: string };
}

const CONTRACT = {
  outcome: "Write a status note",
  verification: "note exists",
  constraints: "workspace only",
  boundaries: "no network",
  stopWhen: "note written",
};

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
    llmApiKey: SECRET,
    approvalTimeoutMs: 2000,
    integrityCheckIntervalMs: 0,
  });
}

beforeEach(async () => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-evidence-"));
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

async function waitForRun(
  client: TestClient,
  sessionId: string,
  predicate: (run: { state: string; budgetReason?: string }) => boolean
): Promise<{ state: string; budgetReason?: string; runId?: string }> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const status = await client.rpc("persistent.status", { sessionId });
    const run = status.result as { state: string; budgetReason?: string; runId?: string };
    if (run && predicate(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for persistent run ${sessionId}`);
}

describe("gateway evidence bundles", () => {
  it("records scrubbed hash-bound evidence on POST_CHECK_FAIL and anchors EVIDENCE_RECORDED", async () => {
    const provider: LlmProvider = {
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
              arguments: {
                path: "broken.json",
                content: `{not json token=${TOKEN} key=${SECRET}`,
              },
            },
          ],
        };
      },
    };
    await handle.close();
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });

    await client.rpc("agent.prompt", {
      sessionId: "post-fail-evidence",
      prompt: "write invalid json",
    });

    const listed = await client.rpc("evidence.list", { sessionId: "post-fail-evidence" });
    const rows = (listed.result as { evidence: EvidenceRow[] }).evidence;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const postFail = rows.find((row) => row.record.source === "post_check_fail");
    expect(postFail).toBeDefined();
    expect(postFail?.record.untrustedData).toBe(true);
    expect(postFail?.integrity.ok).toBe(true);
    expect(JSON.stringify(postFail)).not.toContain(TOKEN);
    expect(JSON.stringify(postFail)).not.toContain(SECRET);

    const diskPath = path.join(
      workspace,
      "verify",
      "evidence",
      `${postFail!.record.evidenceId}.json`
    );
    const disk = fs.readFileSync(diskPath, "utf8");
    expect(disk).not.toContain(TOKEN);
    expect(disk).not.toContain(SECRET);

    const audit = await client.rpc("audit.tail", { limit: 80 });
    const events = (
      audit.result as {
        events: Array<{ code?: string; reason?: string; evidenceSha256?: string }>;
      }
    ).events;
    const recorded = events.filter((event) => event.code === "EVIDENCE_RECORDED");
    expect(recorded.length).toBeGreaterThanOrEqual(1);
    expect(
      recorded.some(
        (event) =>
          event.evidenceSha256 === postFail!.record.evidenceSha256 &&
          (event.reason ?? "").includes(postFail!.record.evidenceId) &&
          (event.reason ?? "").includes(postFail!.record.evidenceSha256)
      )
    ).toBe(true);

    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("records evidence when a persistent verification gate fails", async () => {
    const provider: LlmProvider = {
      id: "persist-gate-fail",
      async complete(_req: LlmCompletionRequest) {
        return {
          content: "",
          toolCalls: [
            {
              id: "fin",
              name: "persistent_finish",
              arguments: { summary: "try again" },
            },
          ],
        };
      },
    };
    await handle.close();
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("persistent.start", {
      sessionId: "sess-gate-fail-evidence",
      origin: "operator_console",
      profile: "local",
      contract: CONTRACT,
      budget: { maxGateFailures: 1, maxRounds: 4 },
      gates: [{ id: "fail", command: "exit 7", timeoutMs: 2000 }],
    });
    await waitForRun(
      client,
      "sess-gate-fail-evidence",
      (item) => item.state === "budget_exceeded" || item.state === "blocked"
    );

    const listed = await client.rpc("evidence.list", {
      sessionId: "sess-gate-fail-evidence",
      source: "gate_fail",
    });
    const rows = (listed.result as { evidence: EvidenceRow[] }).evidence;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]?.record.source).toBe("gate_fail");
    expect(rows[0]?.integrity.ok).toBe(true);

    const audit = await client.rpc("audit.tail", { limit: 120 });
    const events = (
      audit.result as { events: Array<{ code?: string; evidenceSha256?: string }> }
    ).events;
    expect(
      events.some(
        (event) =>
          event.code === "EVIDENCE_RECORDED" &&
          event.evidenceSha256 === rows[0]?.record.evidenceSha256
      )
    ).toBe(true);
    const verify = await client.rpc("audit.verify");
    expect(verify.result).toMatchObject({ ok: true });
  });

  it("serves evidence.list, evidence.get, and evidence.verify and detects disk tampering", async () => {
    const provider: LlmProvider = {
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
    await handle.close();
    await start(provider);
    const client = await connect();
    await client.rpc("settings.setCapability", {
      key: "filesystem.writeWorkspace",
      enabled: true,
      approval: "allow",
    });
    await client.rpc("agent.prompt", {
      sessionId: "rpc-evidence",
      prompt: "write invalid json",
    });

    const listed = await client.rpc("evidence.list", {
      sessionId: "rpc-evidence",
      source: "post_check_fail",
    });
    const rows = (listed.result as { evidence: EvidenceRow[] }).evidence;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const evidenceId = rows[0]!.record.evidenceId;

    const got = await client.rpc("evidence.get", { evidenceId });
    expect(got.result).toMatchObject({
      record: { evidenceId, untrustedData: true },
      integrity: { ok: true },
    });

    const verified = await client.rpc("evidence.verify", { evidenceId });
    expect(verified.result).toMatchObject({ ok: true });
    const verifiedAll = await client.rpc("evidence.verify");
    expect(verifiedAll.result).toMatchObject({ ok: true });

    const filePath = path.join(workspace, "verify", "evidence", `${evidenceId}.json`);
    const original = fs.readFileSync(filePath);
    const tampered = Buffer.from(original);
    tampered[tampered.length - 2] = tampered[tampered.length - 2]! ^ 0x01;
    fs.writeFileSync(filePath, tampered);

    const after = await client.rpc("evidence.verify", { evidenceId });
    expect((after.result as { ok: boolean }).ok).toBe(false);
    const gotTampered = await client.rpc("evidence.get", { evidenceId });
    expect((gotTampered.result as EvidenceRow).integrity.ok).toBe(false);

    const auditOk = await client.rpc("audit.verify");
    expect(auditOk.result).toMatchObject({ ok: true });
  });
});
