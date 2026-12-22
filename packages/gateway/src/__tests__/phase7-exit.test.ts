import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import {
  digestSkillDirectory,
  generateIndexKeyPair,
  signIndex,
  type SignedIndexPayload,
} from "@vanta-prime/skills";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "phase7-exit-gateway-token-012345";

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
  complete: () => Promise<{
    content: string;
    toolCalls: unknown[];
    usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  }>;
}): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase7-exit-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
    provider: provider
      ? {
          id: "phase7-exit-provider",
          complete: provider.complete,
        }
      : undefined,
    model: "phase7-exit-model",
  });
  client = await TestClient.connect(handle.port);
  return client;
}

async function enable(
  c: TestClient,
  key: string,
  approval: "allow" | "ask" = "allow"
): Promise<void> {
  const result = await c.rpc("settings.setCapability", {
    key,
    enabled: true,
    approval,
  });
  expect(result.error).toBeUndefined();
}

function writeSkill(root: string, name: string): void {
  const skillDir = path.join(root, name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, "SKILL.md"),
    `---
name: ${name}
description: ${name} helper skill.
---

Follow the documented steps.
`
  );
}

function auditLog(): AuditLog {
  return new AuditLog(path.join(workspace!, "vanta.db"));
}

describe("Phase 7 exit criteria", () => {
  it("isolates grants, workspaces, and skills across two live routed agents", async () => {
    const c = await startGateway();
    await enable(c, "filesystem.readWorkspace", "allow");
    await enable(c, "filesystem.writeWorkspace", "allow");

    const alpha = await c.rpc("agents.create", {
      id: "agent-alpha",
      name: "Alpha",
      description: "Reader agent.",
      systemPrompt: "Read.",
      skills: ["skill-s1"],
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    const beta = await c.rpc("agents.create", {
      id: "agent-beta",
      name: "Beta",
      description: "Writer agent.",
      systemPrompt: "Write.",
      skills: ["skill-s2"],
      capabilities: {
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
      },
    });
    expect(alpha.error).toBeUndefined();
    expect(beta.error).toBeUndefined();
    const alphaProfile = alpha.result as { workspaceRoot: string };
    const betaProfile = beta.result as { workspaceRoot: string };

    writeSkill(path.join(workspace!, "skills"), "skill-s1");
    writeSkill(path.join(workspace!, "skills"), "skill-s2");
    fs.writeFileSync(path.join(alphaProfile.workspaceRoot, "own.txt"), "alpha\n");
    fs.writeFileSync(path.join(betaProfile.workspaceRoot, "secret.txt"), "beta\n");

    const routes = await c.rpc("agents.routes.set", {
      rules: [
        {
          id: "alpha-read",
          priority: 10,
          match: { origin: "operator", topic: "read" },
          targetAgentId: "agent-alpha",
          enabled: true,
        },
        {
          id: "beta-write",
          priority: 10,
          match: { origin: "operator", topic: "write" },
          targetAgentId: "agent-beta",
          enabled: true,
        },
      ],
    });
    expect(routes.error).toBeUndefined();

    const routedAlpha = await c.rpc("agents.routes.resolve", {
      origin: "operator",
      topic: "read",
    });
    expect(routedAlpha.result).toMatchObject({
      profile: { id: "agent-alpha" },
    });
    const routedBeta = await c.rpc("agents.routes.resolve", {
      origin: "operator",
      topic: "write",
    });
    expect(routedBeta.result).toMatchObject({
      profile: { id: "agent-beta" },
    });

    const deniedCap = await c.rpc("agents.capability.evaluate", {
      agentId: "agent-alpha",
      capability: "filesystem.writeWorkspace",
      args: { path: "secret.txt", content: "nope" },
    });
    expect(deniedCap.result).toMatchObject({
      allowed: false,
      code: "AGENT_CAPABILITY_DENIED",
    });

    const traversal = await c.rpc("agents.workspace.assert", {
      agentId: "agent-alpha",
      path: path.join("..", "agent-beta", "secret.txt"),
    });
    expect(traversal.error?.message).toMatch(/AGENT_WORKSPACE_VIOLATION/);

    const linkPath = path.join(alphaProfile.workspaceRoot, "escape-link");
    fs.symlinkSync(betaProfile.workspaceRoot, linkPath);
    const symlink = await c.rpc("agents.workspace.assert", {
      agentId: "agent-alpha",
      path: path.join("escape-link", "secret.txt"),
    });
    expect(symlink.error?.message).toMatch(/AGENT_WORKSPACE_VIOLATION/);

    const deniedSkill = await c.rpc("agents.skill.assert", {
      agentId: "agent-alpha",
      skillId: "skill-s2",
    });
    expect(deniedSkill.error?.message).toMatch(/AGENT_SKILL_DENIED/);

    const allowedSkill = await c.rpc("agents.skill.assert", {
      agentId: "agent-alpha",
      skillId: "skill-s1",
    });
    expect(allowedSkill.error).toBeUndefined();

    const audit = auditLog();
    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain("AGENT_CAPABILITY_DENIED");
    expect(codes).toContain("AGENT_WORKSPACE_VIOLATION");
    expect(codes).toContain("AGENT_SKILL_DENIED");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("stamps agent origin, rejects spoofing and loops, and blocks relay grant inheritance", async () => {
    const c = await startGateway();
    await enable(c, "filesystem.readWorkspace", "ask");
    await enable(c, "filesystem.writeWorkspace", "allow");
    await enable(c, "shell.localExec", "allow");

    await c.rpc("agents.create", {
      id: "agent-alpha",
      name: "Alpha",
      description: "Sender.",
      systemPrompt: "Send.",
      capabilities: {
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: true, approval: "allow" },
      },
      messaging: {
        allowSendTo: ["agent-beta"],
        allowReceiveFrom: ["agent-beta"],
        maxHopDepth: 2,
        allowedRelayCapabilities: ["filesystem.writeWorkspace", "shell.localExec"],
      },
    });
    await c.rpc("agents.create", {
      id: "agent-beta",
      name: "Beta",
      description: "Recipient.",
      systemPrompt: "Receive.",
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "ask" },
      },
      messaging: {
        allowSendTo: ["agent-alpha", "agent-gamma"],
        allowReceiveFrom: ["agent-alpha"],
        maxHopDepth: 2,
        allowedRelayCapabilities: ["filesystem.readWorkspace"],
      },
    });
    await c.rpc("agents.create", {
      id: "agent-gamma",
      name: "Gamma",
      description: "Relay target.",
      systemPrompt: "Relay.",
      messaging: {
        allowSendTo: [],
        allowReceiveFrom: ["agent-beta"],
        maxHopDepth: 2,
      },
    });

    const sent = await c.rpc("agents.send", {
      agentId: "agent-alpha",
      toAgentId: "agent-beta",
      payload: { text: "handoff" },
    });
    expect(sent.error).toBeUndefined();
    expect(sent.result).toMatchObject({
      origin: "agent:agent-alpha",
      fromAgentId: "agent-alpha",
      toAgentId: "agent-beta",
    });
    const firstId = (sent.result as { id: string }).id;

    const spoofed = await c.rpc("agents.send", {
      agentId: "agent-alpha",
      toAgentId: "agent-beta",
      payload: "spoof",
      origin: "operator",
    });
    expect(spoofed.error?.message).toMatch(/AGENT_ORIGIN_SPOOF_DENIED/);

    const loop = await c.rpc("agents.send", {
      agentId: "agent-beta",
      toAgentId: "agent-alpha",
      payload: "loop",
      parentMessageId: firstId,
    });
    expect(loop.error?.message).toMatch(/AGENT_MESSAGE_LOOP_DENIED/);

    await c.rpc("agents.update", {
      id: "agent-alpha",
      messaging: {
        allowSendTo: ["agent-beta"],
        allowReceiveFrom: ["agent-beta"],
        maxHopDepth: 1,
        allowedRelayCapabilities: ["filesystem.writeWorkspace"],
      },
    });
    await c.rpc("agents.update", {
      id: "agent-beta",
      messaging: {
        allowSendTo: ["agent-alpha", "agent-gamma"],
        allowReceiveFrom: ["agent-alpha"],
        maxHopDepth: 1,
        allowedRelayCapabilities: ["filesystem.readWorkspace"],
      },
    });
    const hop = await c.rpc("agents.send", {
      agentId: "agent-beta",
      toAgentId: "agent-gamma",
      payload: "too-far",
      parentMessageId: firstId,
    });
    expect(hop.error?.message).toMatch(/AGENT_HOP_LIMIT_EXCEEDED/);

    const inherited = await c.rpc("agents.relay.evaluate", {
      agentId: "agent-beta",
      origin: "agent:agent-alpha",
      capability: "filesystem.writeWorkspace",
    });
    expect(inherited.result).toMatchObject({
      allowed: false,
      code: "AGENT_RELAY_CAPABILITY_DENIED",
    });

    const askRelay = await c.rpc("agents.relay.evaluate", {
      agentId: "agent-beta",
      origin: "agent:agent-alpha",
      capability: "filesystem.readWorkspace",
    });
    expect(askRelay.result).toMatchObject({
      allowed: true,
      mode: "ask",
    });

    const pending = await c.rpc("approval.list");
    expect(
      ((pending.result as { approvals: unknown[] }).approvals ?? []).length
    ).toBe(0);

    const audit = auditLog();
    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain("AGENT_ORIGIN_SPOOF_DENIED");
    expect(codes).toContain("AGENT_RELAY_CAPABILITY_DENIED");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("rejects tampered signed indexes and records SKILL.md import provenance", async () => {
    const c = await startGateway();
    const pair = generateIndexKeyPair("ops-1");
    const added = await c.rpc("index.keys.add", {
      keyId: pair.keyId,
      publicKeyPem: pair.publicKeyPem,
    });
    expect(added.error).toBeUndefined();

    const artifactPath = path.join(workspace!, "artifact.txt");
    fs.writeFileSync(artifactPath, "phase7 artifact\n");
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(artifactPath)).digest("hex");
    const payload: SignedIndexPayload = {
      version: 1,
      indexId: "phase7-index",
      publishedAt: "2026-12-22T00:00:00.000Z",
      entries: [
        {
          id: "skill-s1",
          kind: "skill",
          version: "1.0.0",
          sha256,
          declaredCapabilities: [],
          relativePath: "artifact.txt",
          metadata: {},
        },
      ],
    };
    const envelope = signIndex(payload, pair.keyId, pair.privateKeyPem);
    const verified = await c.rpc("index.verify", {
      envelope,
      requireSigned: true,
      artifacts: [{ id: "skill-s1", path: artifactPath }],
    });
    expect(verified.result).toMatchObject({ ok: true, keyId: "ops-1" });

    const tampered = await c.rpc("index.verify", {
      envelope: { ...envelope, payload: { ...payload, indexId: "tampered" } },
      requireSigned: true,
    });
    expect(tampered.result).toMatchObject({
      ok: false,
      code: "INDEX_SIGNATURE_INVALID",
    });

    const unknown = await c.rpc("index.verify", {
      envelope: { ...envelope, keyId: "missing-key" },
      requireSigned: true,
    });
    expect(unknown.result).toMatchObject({
      ok: false,
      code: "INDEX_UNTRUSTED_KEY",
    });

    fs.writeFileSync(artifactPath, "tampered artifact\n");
    const mismatch = await c.rpc("index.verify", {
      envelope,
      requireSigned: true,
      artifacts: [{ id: "skill-s1", path: artifactPath }],
    });
    expect(mismatch.result).toMatchObject({
      ok: false,
      code: "INDEX_DIGEST_MISMATCH",
    });

    const source = path.join(workspace!, "library");
    writeSkill(source, "skill-s1");
    const skillDigest = digestSkillDirectory(path.join(source, "skill-s1"));
    const importEnvelope = signIndex(
      {
        version: 1,
        indexId: "phase7-import-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "skill-s1",
            kind: "skill",
            version: "1.0.0",
            sha256: skillDigest,
            declaredCapabilities: [],
            relativePath: "skill-s1",
            metadata: {},
          },
        ],
      },
      pair.keyId,
      pair.privateKeyPem
    );
    const imported = await c.rpc("skills.import", {
      sourceDir: source,
      targetDir: path.join(workspace!, "skills"),
      envelope: importEnvelope,
    });
    expect(imported.error).toBeUndefined();
    expect(imported.result).toMatchObject({ ok: true });
    const sidecarPath = path.join(
      workspace!,
      "skills",
      "skill-s1",
      ".vanta-provenance.json"
    );
    expect(fs.existsSync(sidecarPath)).toBe(true);
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, "utf8")) as {
      sha256: string;
      schemaVersion?: string;
    };
    expect(sidecar.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sidecar.schemaVersion).toBe("1.0");

    const revoked = await c.rpc("index.keys.revoke", { keyId: "ops-1" });
    expect(revoked.error).toBeUndefined();
    const afterRevoke = await c.rpc("index.verify", {
      envelope,
      requireSigned: true,
    });
    expect(afterRevoke.result).toMatchObject({
      ok: false,
      code: "INDEX_KEY_REVOKED",
    });

    const pair2 = generateIndexKeyPair("ops-2");
    await c.rpc("index.keys.add", {
      keyId: pair2.keyId,
      publicKeyPem: pair2.publicKeyPem,
    });
    const escapeSource = path.join(workspace!, "escape-library");
    writeSkill(escapeSource, "skill-s1");
    const outside = path.join(workspace!, "outside-secret.txt");
    fs.writeFileSync(outside, "secret\n");
    fs.symlinkSync(outside, path.join(escapeSource, "skill-s1", "escape.txt"));
    const escapeEnvelope = signIndex(
      {
        version: 1,
        indexId: "phase7-escape-index",
        publishedAt: "2026-12-22T00:00:00.000Z",
        entries: [
          {
            id: "skill-s1",
            kind: "skill",
            version: "1.0.0",
            sha256: "b".repeat(64),
            declaredCapabilities: [],
            relativePath: "skill-s1",
            metadata: {},
          },
        ],
      },
      pair2.keyId,
      pair2.privateKeyPem
    );
    const escaped = await c.rpc("skills.import", {
      sourceDir: escapeSource,
      targetDir: path.join(workspace!, "imported-escape"),
      envelope: escapeEnvelope,
    });
    expect(escaped.result).toMatchObject({ ok: false });
    expect(
      ((escaped.result as { rejected: Array<{ code: string }> }).rejected[0] ?? {}).code
    ).toBe("SKILL_IMPORT_PATH_ESCAPE");

    const audit = auditLog();
    const codes = audit.listAll().map((entry) => entry.code);
    expect(codes).toContain("INDEX_VERIFY_OK");
    expect(codes).toContain("INDEX_SIGNATURE_INVALID");
    expect(codes).toContain("INDEX_UNTRUSTED_KEY");
    expect(codes).toContain("INDEX_DIGEST_MISMATCH");
    expect(codes).toContain("INDEX_KEY_REVOKED");
    expect(codes).toContain("SKILL_IMPORT_OK");
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("records parent/child timeline spans, cost rollups, and scrubs secrets before persistence", async () => {
    const fixtureSecret = ["fixture", "observe", "secret"].join("-");
    const c = await startGateway({
      complete: async () => ({
        content: "phase7 observed turn",
        toolCalls: [],
        usage: { promptTokens: 11, completionTokens: 3, totalTokens: 14 },
      }),
    });
    await c.rpc("agents.create", {
      id: "agent-alpha",
      name: "Alpha",
      description: "Sender.",
      systemPrompt: "Send.",
      messaging: { allowSendTo: ["agent-beta"], allowReceiveFrom: ["agent-beta"] },
    });
    await c.rpc("agents.create", {
      id: "agent-beta",
      name: "Beta",
      description: "Recipient.",
      systemPrompt: "Receive.",
      messaging: { allowSendTo: ["agent-alpha"], allowReceiveFrom: ["agent-alpha"] },
    });
    await c.rpc("agents.routes.set", {
      rules: [
        {
          id: "alpha-default",
          priority: 10,
          match: { default: true },
          targetAgentId: "agent-alpha",
          enabled: true,
        },
      ],
    });

    const runId = "phase7-observe-run";
    const resolved = await c.rpc("agents.routes.resolve", {
      origin: "operator",
      topic: "status",
      runId,
    });
    expect(resolved.error).toBeUndefined();

    const sent = await c.rpc("agents.send", {
      agentId: "agent-alpha",
      toAgentId: "agent-beta",
      payload: { text: "handoff" },
      runId,
      authorization: fixtureSecret,
      imageBytes: [1, 2, 3, 4],
    });
    expect(sent.error).toBeUndefined();

    const prompt = await c.rpc("agent.prompt", {
      prompt: "hello phase7",
      sessionId: runId,
    });
    expect(prompt.error).toBeUndefined();

    const timeline = await c.rpc("observability.timeline.list", { runId });
    expect(timeline.error).toBeUndefined();
    const spans = (
      timeline.result as {
        spans: Array<{
          operation: string;
          parentSpanId: string | null;
          attributes: Record<string, unknown>;
        }>;
      }
    ).spans;
    const parent = spans.find((span) => span.operation === "run") as
      | { spanId: string; parentSpanId: string | null }
      | undefined;
    expect(parent).toBeDefined();
    expect(spans.some((span) => span.operation === "agents.routes.resolve")).toBe(true);
    expect(spans.some((span) => span.operation === "agents.send")).toBe(true);
    expect(spans.some((span) => span.operation === "agent.prompt")).toBe(true);
    expect(
      spans
        .filter((span) => span.operation !== "run")
        .every((span) => span.parentSpanId === parent?.spanId)
    ).toBe(true);

    const run = await c.rpc("observability.timeline.getRun", { runId });
    expect(run.error).toBeUndefined();
    expect(
      (run.result as { usage: Array<{ inputTokens: number }> }).usage.some(
        (row) => row.inputTokens >= 11
      )
    ).toBe(true);

    const summary = await c.rpc("observability.usage.summary", {});
    expect(summary.error).toBeUndefined();
    expect(
      (summary.result as { totals: { records: number; inputTokens: number } }).totals
        .inputTokens
    ).toBeGreaterThanOrEqual(11);

    const dbPath = path.join(workspace!, "observability.db");
    const raw = fs.readFileSync(dbPath);
    expect(raw.includes(Buffer.from(fixtureSecret))).toBe(false);
    const sendSpan = spans.find((span) => span.operation === "agents.send");
    const encoded = JSON.stringify(sendSpan?.attributes ?? {});
    expect(encoded).not.toContain(fixtureSecret);
    expect(encoded).toMatch(/redacted|omitted/);
  });

  it("blocks a live beta fs_read of alpha's workspace with AGENT_WORKSPACE_VIOLATION", async () => {
    const toolMessages: string[] = [];
    let round = 0;
    const c = await startGateway({
      complete: async (req?: { messages?: Array<{ role: string; content: string }> }) => {
        if (round++ === 0) {
          return {
            content: "",
            toolCalls: [
              {
                id: "t-escape",
                name: "fs_read",
                arguments: { path: path.join("..", "alpha", "secret.txt") },
              },
            ],
          };
        }
        for (const message of req?.messages ?? []) {
          if (message.role === "tool") toolMessages.push(message.content);
        }
        return { content: "done", toolCalls: [] };
      },
    } as never);
    await enable(c, "filesystem.readWorkspace", "allow");
    const alpha = await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Owner.",
      systemPrompt: "Own.",
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    const beta = await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Peer.",
      systemPrompt: "Peer.",
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    expect(alpha.error).toBeUndefined();
    expect(beta.error).toBeUndefined();
    const alphaRoot = (alpha.result as { workspaceRoot: string }).workspaceRoot;
    fs.writeFileSync(path.join(alphaRoot, "secret.txt"), "alpha-secret\n");

    const prompt = await c.rpc("agent.prompt", {
      prompt: "read the peer secret",
      sessionId: "beta-escape",
      agentId: "beta",
    });
    expect(prompt.error).toBeUndefined();
    expect(toolMessages.join("\n")).toMatch(/AGENT_WORKSPACE_VIOLATION/);
    expect(toolMessages.join("\n")).not.toContain("alpha-secret");
  });

  it("runs a live relayed turn without capability escalation and preserves ask", async () => {
    let round = 0;
    const toolMessages: string[] = [];
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-phase7-relay-"));
    handle = await createGateway({
      workspaceRoot: workspace,
      token: TOKEN,
      host: "127.0.0.1",
      port: 0,
      integrityCheckIntervalMs: 0,
      provider: {
        id: "relay-provider",
        complete: async (req) => {
          if (round++ === 0) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "t-write",
                  name: "fs_write",
                  arguments: { path: "out.txt", content: "nope" },
                },
                {
                  id: "t-read",
                  name: "fs_read",
                  arguments: { path: "note.txt" },
                },
              ],
            };
          }
          for (const message of req.messages) {
            if (message.role === "tool") toolMessages.push(String(message.content));
          }
          return { content: "relay complete", toolCalls: [] };
        },
      },
      model: "relay-model",
    });
    client = await TestClient.connect(handle.port);
    const c = client;
    await enable(c, "filesystem.readWorkspace", "ask");
    await enable(c, "filesystem.writeWorkspace", "allow");
    await enable(c, "scheduler.cronWrite", "allow");
    const alpha = await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Sender.",
      systemPrompt: "Send.",
      capabilities: {
        "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
      },
      messaging: {
        allowSendTo: ["beta"],
        allowReceiveFrom: ["beta"],
        allowedRelayCapabilities: ["filesystem.writeWorkspace"],
      },
    });
    const beta = await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Recipient.",
      systemPrompt: "Receive.",
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "ask" },
      },
      messaging: {
        allowSendTo: ["alpha"],
        allowReceiveFrom: ["alpha"],
        allowedRelayCapabilities: ["filesystem.readWorkspace"],
      },
    });
    expect(alpha.error).toBeUndefined();
    expect(beta.error).toBeUndefined();
    const betaRoot = (beta.result as { workspaceRoot: string }).workspaceRoot;
    fs.writeFileSync(path.join(betaRoot, "note.txt"), "beta-note\n");

    const sent = await c.rpc("agents.send", {
      agentId: "alpha",
      toAgentId: "beta",
      payload: { text: "please read" },
    });
    expect(sent.error).toBeUndefined();

    const deadline = Date.now() + 6000;
    let pendingApprovals = 0;
    while (Date.now() < deadline) {
      const pending = await c.rpc("approval.list");
      pendingApprovals = ((pending.result as { approvals?: unknown[] }).approvals ?? []).length;
      if (toolMessages.length > 0 || pendingApprovals > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const joined = toolMessages.join("\n");
    const audit = auditLog();
    const codes = audit.listAll().map((entry) => entry.code);
    audit.close();
    expect(
      /AGENT_RELAY_CAPABILITY_DENIED|AGENT_CAPABILITY_DENIED/.test(joined) ||
        codes.includes("AGENT_RELAY_CAPABILITY_DENIED") ||
        codes.includes("AGENT_CAPABILITY_DENIED")
    ).toBe(true);
    expect(
      pendingApprovals > 0 ||
        joined.includes("APPROVAL_REQUIRED") ||
        codes.includes("REQUIRE_APPROVAL")
    ).toBe(true);
  });
});
