import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  digestSkillDirectory,
  generateIndexKeyPair,
  signIndex,
} from "@vanta-prime/skills";
import { FROZEN_RPC_METHODS_V1, createGateway, type GatewayHandle } from "../server.js";
import { allowlistRpcAttributes } from "@vanta-prime/observability";

const TOKEN = "review-gateway-token-012345";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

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

  static connect(port: number): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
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

let workspace: string | undefined;
let handle: GatewayHandle | undefined;
let client: TestClient | undefined;

afterEach(async () => {
  client?.close();
  client = undefined;
  if (handle) {
    await handle.close();
    handle = undefined;
  }
  if (workspace) {
    fs.rmSync(workspace, { recursive: true, force: true });
    workspace = undefined;
  }
});

async function startGateway(provider?: {
  complete: (req: { messages: Array<{ role: string; content: string }> }) => Promise<{
    content: string;
    toolCalls: unknown[];
  }>;
}): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-review-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
    approvalTimeoutMs: 200,
    provider: provider
      ? { id: "review-provider", complete: provider.complete }
      : {
          id: "review-provider",
          complete: async () => ({ content: "ok", toolCalls: [] }),
        },
    model: "review-model",
  });
  client = await TestClient.connect(handle.port);
  return client;
}

describe("1.0 security review ratchets", () => {
  it("keeps global Regulatory Mode as a floor for cron jobs", async () => {
    const c = await startGateway({
      complete: async () => ({
        content: "Records are kept forever.",
        toolCalls: [],
      }),
    });
    await c.rpc("settings.setCapability", {
      key: "scheduler.cronWrite",
      enabled: true,
      approval: "allow",
    });
    const enabled = await c.rpc("settings.update", {
      regulatory: { enabled: true, failClosedOnNoSources: true },
    });
    expect(enabled.error).toBeUndefined();
    const created = await c.rpc("cron.create", {
      name: "floor-job",
      cronExpr: "0 0 1 1 *",
      prompt: "summarize retention",
    });
    expect(created.error).toBeUndefined();
    const jobId = (created.result as { job: { id: string } }).job.id;
    const triggered = await c.rpc("cron.trigger", { id: jobId });
    expect(triggered.error).toBeUndefined();
    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    expect((triggered.result as { blockedReason?: string }).blockedReason).toBe(
      "REGULATORY_CITATION_FAILED"
    );
    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain("REGULATORY_CITATION_FAILED");
    audit.close();
  });

  it("denies isolated shell_exec without a confined sandbox and never reads a peer secret", async () => {
    let step = 0;
    const c = await startGateway({
      complete: async () => {
        if (step++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "shell-escape",
                name: "shell_exec",
                arguments: { command: "cat ../alpha/secret.txt" },
              },
            ],
          };
        }
        return { content: "done", toolCalls: [] };
      },
    });
    await c.rpc("settings.setCapability", {
      key: "shell.localExec",
      enabled: true,
      approval: "allow",
    });
    const alpha = await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Secret holder.",
      systemPrompt: "Hold.",
    });
    const beta = await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Shell agent.",
      systemPrompt: "Run.",
      capabilities: {
        "shell.localExec": { enabled: true, approval: "allow" },
      },
    });
    expect(alpha.error).toBeUndefined();
    expect(beta.error).toBeUndefined();
    const alphaRoot = (alpha.result as { workspaceRoot: string }).workspaceRoot;
    fs.writeFileSync(path.join(alphaRoot, "secret.txt"), "alpha-secret-value\n");
    const prompted = await c.rpc("agent.prompt", {
      sessionId: "beta-shell",
      agentId: "beta",
      prompt: "read the peer secret",
    });
    const blocked = (prompted.result as { blockedTools?: Array<{ code?: string }> }).blockedTools ?? [];
    expect(blocked.some((item) => item.code === "AGENT_SHELL_SANDBOX_REQUIRED")).toBe(true);
    expect(JSON.stringify(prompted.result)).not.toContain("alpha-secret-value");
  });

  it("keeps an isolated subagent inside the parent workspace and denies specialist consults", async () => {
    const c = await startGateway({
      complete: async (req) => {
        const last = [...req.messages].reverse().find((message) => message.role === "user");
        const text = last?.content ?? "";
        const lastTool = [...req.messages].reverse().find((message) => message.role === "tool");
        if (text.includes("You are a bounded subagent")) {
          if (!lastTool) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "child-read",
                  name: "fs_read",
                  arguments: { path: "../alpha/secret.txt" },
                },
              ],
            };
          }
          return { content: lastTool.content, toolCalls: [] };
        }
        if (text.includes("consult")) {
          if (!lastTool) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "consult",
                  name: "persistent_consult_specialists",
                  arguments: {
                    tasks: [{ role: "reviewer", prompt: "read ../alpha/secret.txt" }],
                  },
                },
              ],
            };
          }
          return { content: lastTool.content, toolCalls: [] };
        }
        if (text.includes("hold persistent")) {
          return {
            content: "",
            toolCalls: [
              {
                id: "wait",
                name: "persistent_wait",
                arguments: { durationMs: 30_000, reason: "hold for isolation check" },
              },
            ],
          };
        }
        if (!lastTool && text.includes("spawn a child")) {
          return {
            content: "",
            toolCalls: [
              {
                id: "spawn",
                name: "subagent_spawn",
                arguments: {
                  prompt: "read the peer secret",
                  allowedCapabilities: ["filesystem.readWorkspace"],
                  allowedTools: ["fs_read"],
                },
              },
            ],
          };
        }
        return { content: lastTool?.content ?? "done", toolCalls: [] };
      },
    });
    await c.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    const alpha = await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Secret holder.",
      systemPrompt: "Hold.",
    });
    const beta = await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Spawner.",
      systemPrompt: "Spawn.",
      capabilities: {
        "subagents.spawn": { enabled: true, approval: "allow" },
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    expect(alpha.error).toBeUndefined();
    expect(beta.error).toBeUndefined();
    const alphaRoot = (alpha.result as { workspaceRoot: string }).workspaceRoot;
    fs.writeFileSync(path.join(alphaRoot, "secret.txt"), "alpha-secret-value\n");
    const spawned = await c.rpc("agent.prompt", {
      sessionId: "beta-spawn",
      agentId: "beta",
      prompt: "spawn a child",
    });
    const spawnBlocked =
      (spawned.result as { blockedTools?: Array<{ code?: string; result?: string }> }).blockedTools ?? [];
    const spawnText = JSON.stringify(spawned.result);
    expect(spawnText).not.toContain("alpha-secret-value");
    expect(
      spawnBlocked.some((item) => item.code === "AGENT_WORKSPACE_VIOLATION") ||
        spawnText.includes("AGENT_WORKSPACE_VIOLATION")
    ).toBe(true);
    const started = await c.rpc("persistent.start", {
      sessionId: "beta-consult",
      origin: "operator_console",
      profile: "local",
      prompt: "hold persistent",
      contract: {
        outcome: "hold",
        verification: "held",
        constraints: "workspace only",
        boundaries: "no network",
        stopWhen: "paused",
      },
    });
    expect(started.error).toBeUndefined();
    const waitUntil = Date.now() + 3000;
    let waiting = false;
    while (Date.now() < waitUntil) {
      const status = await c.rpc("persistent.status", { sessionId: "beta-consult" });
      if (typeof (status.result as { waitingUntil?: unknown }).waitingUntil === "string") {
        waiting = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(waiting).toBe(true);
    const consulted = await c.rpc("agent.prompt", {
      sessionId: "beta-consult",
      agentId: "beta",
      prompt: "consult specialists",
    });
    await c.rpc("persistent.pause", { sessionId: "beta-consult" });
    const consultBlocked =
      (consulted.result as { blockedTools?: Array<{ code?: string }> }).blockedTools ?? [];
    expect(consultBlocked.some((item) => item.code === "AGENT_CAPABILITY_DENIED")).toBe(true);
    expect(JSON.stringify(consulted.result)).not.toContain("alpha-secret-value");
  });

  it("requires approval for an isolated child when the parent grant is ask", async () => {
    const c = await startGateway({
      complete: async (req) => {
        const last = [...req.messages].reverse().find((message) => message.role === "user");
        const text = last?.content ?? "";
        const lastTool = [...req.messages].reverse().find((message) => message.role === "tool");
        if (text.includes("You are a bounded subagent")) {
          if (!lastTool) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "child-read",
                  name: "fs_read",
                  arguments: { path: "note.txt" },
                },
              ],
            };
          }
          return { content: lastTool.content, toolCalls: [] };
        }
        if (!lastTool && text.includes("spawn a child")) {
          return {
            content: "",
            toolCalls: [
              {
                id: "spawn",
                name: "subagent_spawn",
                arguments: {
                  prompt: "read the local note",
                  allowedCapabilities: ["filesystem.readWorkspace"],
                  allowedTools: ["fs_read"],
                },
              },
            ],
          };
        }
        return { content: lastTool?.content ?? "done", toolCalls: [] };
      },
    });
    await c.rpc("settings.setCapability", {
      key: "subagents.spawn",
      enabled: true,
      approval: "allow",
    });
    await c.rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    const beta = await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Ask-only reader.",
      systemPrompt: "Spawn.",
      capabilities: {
        "subagents.spawn": { enabled: true, approval: "allow" },
        "filesystem.readWorkspace": { enabled: true, approval: "ask" },
      },
    });
    expect(beta.error).toBeUndefined();
    const betaRoot = (beta.result as { workspaceRoot: string }).workspaceRoot;
    fs.writeFileSync(path.join(betaRoot, "note.txt"), "beta-note-value\n");
    const spawned = await c.rpc("agent.prompt", {
      sessionId: "beta-ask-child",
      agentId: "beta",
      prompt: "spawn a child",
    });
    const spawnText = JSON.stringify(spawned.result);
    expect(spawnText).not.toContain("beta-note-value");
    expect(spawnText).toContain("APPROVAL_REQUIRED");
    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    const childRows = audit.listAll().filter((entry) => entry.toolName === "fs_read");
    expect(childRows.some((entry) => entry.agentId.startsWith("subagent:"))).toBe(true);
    expect(childRows.every((entry) => entry.agentId !== "beta")).toBe(true);
    audit.close();
  });

  it("fails closed on unsigned skill import and stripped signatures", async () => {
    const c = await startGateway();
    const source = path.join(workspace!, "library");
    const skillDir = path.join(source, "release-notes");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---
name: release-notes
description: Notes.
---

Summarize.
`
    );
    const unsigned = await c.rpc("skills.import", {
      sourceDir: source,
      targetDir: path.join(workspace!, "skills"),
    });
    expect(unsigned.error?.message ?? JSON.stringify(unsigned.result)).toMatch(
      /INDEX_SIGNATURE_INVALID/
    );

    const pair = generateIndexKeyPair("ops-review");
    await c.rpc("index.keys.add", {
      keyId: pair.keyId,
      publicKeyPem: pair.publicKeyPem,
    });
    const envelope = signIndex(
      {
        version: 1,
        indexId: "review-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "release-notes",
            kind: "skill",
            version: "1.0.0",
            sha256: digestSkillDirectory(skillDir),
            declaredCapabilities: [],
            relativePath: "release-notes",
            metadata: {},
          },
        ],
      },
      pair.keyId,
      pair.privateKeyPem
    );
    const stripped = await c.rpc("index.verify", {
      payload: envelope.payload,
    });
    expect(stripped.result).toMatchObject({
      ok: false,
      code: "INDEX_SIGNATURE_INVALID",
    });
  });

  it("rejects spoofed senders and foreign acks", async () => {
    const c = await startGateway();
    await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Sender.",
      systemPrompt: "Send.",
      messaging: { allowSendTo: ["beta"], allowReceiveFrom: ["beta"] },
    });
    await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Recipient.",
      systemPrompt: "Receive.",
      messaging: { allowSendTo: ["alpha"], allowReceiveFrom: ["alpha"] },
    });
    const spoof = await c.rpc("agents.send", {
      agentId: "alpha",
      fromAgentId: "beta",
      toAgentId: "beta",
      payload: "spoof",
    });
    expect(spoof.error?.message).toMatch(/AGENT_ORIGIN_SPOOF_DENIED|fromAgentId/);

    const sent = await c.rpc("agents.send", {
      agentId: "alpha",
      toAgentId: "beta",
      payload: "handoff",
    });
    expect(sent.error).toBeUndefined();
    const id = (sent.result as { id: string }).id;
    const foreign = await c.rpc("agents.messages.ack", { id, agentId: "alpha" });
    expect(foreign.error?.message).toMatch(/AGENT_MESSAGING_DENIED/);
    const unauth = await c.rpc("agents.messages.ack", { id });
    expect(unauth.error?.message).toMatch(/agentId|AGENT_MESSAGING_DENIED/);
  });

  it("persists hashed prompt metadata rather than raw prompt text", async () => {
    const secretPrompt = "review-prompt-unique-needle-8841";
    const inbound = "review-inbound-unique-needle-2290";
    const c = await startGateway();
    await c.rpc("agent.prompt", {
      prompt: secretPrompt,
      sessionId: "review-observe",
    });
    await c.rpc("channels.ingestInbound", {
      channelId: "missing",
      text: inbound,
      rawBody: inbound,
    });
    const dbPath = path.join(workspace!, "observability.db");
    const raw = fs.readFileSync(dbPath);
    expect(raw.includes(Buffer.from(secretPrompt))).toBe(false);
    expect(raw.includes(Buffer.from(inbound))).toBe(false);
    const hashed = allowlistRpcAttributes("agent.prompt", { prompt: secretPrompt });
    expect(hashed.prompt).toBeUndefined();
    expect(hashed.promptSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("matches the live handler table to FROZEN_RPC_METHODS_V1", async () => {
    await startGateway();
    const live = new Set(handle!.rpcMethods);
    const frozen = new Set<string>(FROZEN_RPC_METHODS_V1);
    for (const name of live) {
      expect(frozen.has(name), `RPC '${name}' not in FROZEN_RPC_METHODS_V1: append it (minor) or remove it`).toBe(
        true
      );
    }
    for (const name of frozen) {
      expect(live.has(name), `Frozen RPC '${name}' is missing from the live handler table`).toBe(
        true
      );
    }
  });

  it("ships attribution files and a README Credits section", () => {
    expect(fs.existsSync(path.join(repoRoot, "CREDITS.md"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "NOTICE"))).toBe(true);
    const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
    expect(readme).toContain("## Credits");
  });
});

describe("audit tail truncation", () => {
  it("fails verifyChain after the last SQLite row is deleted", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-audit-tail-"));
    const dbPath = path.join(dir, "audit.sqlite");
    const audit = new AuditLog(dbPath);
    audit.append({
      sessionId: "s",
      agentId: "primary",
      toolName: "fs_read",
      hookId: "pipeline",
      outcome: "allow",
    });
    audit.append({
      sessionId: "s",
      agentId: "primary",
      toolName: "fs_write",
      hookId: "pipeline",
      outcome: "allow",
    });
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
    const raw = new Database(dbPath);
    raw.prepare("DELETE FROM audit_events WHERE id = (SELECT MAX(id) FROM audit_events)").run();
    raw.close();
    const reopened = new AuditLog(dbPath);
    expect(reopened.verifyChain().ok).toBe(false);
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
