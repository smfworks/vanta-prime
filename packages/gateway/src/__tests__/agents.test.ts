import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "@vanta-prime/policy";
import { createGateway, type GatewayHandle } from "../server.js";

const TOKEN = "test-gateway-token-0123456789";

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

  static connectTicket(port: number, ticket: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?ticket=${ticket}`);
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

async function startGateway(): Promise<TestClient> {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-gw-agents-"));
  handle = await createGateway({
    workspaceRoot: workspace,
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    integrityCheckIntervalMs: 0,
  });
  client = await TestClient.connect(handle.port, TOKEN);
  return client;
}

describe("gateway agents RPCs", () => {
  it("round-trips profile CRUD, routing rules, and resolve", async () => {
    const c = await startGateway();

    const created = await c.rpc("agents.create", {
      id: "ops",
      name: "Ops",
      description: "Handles operations traffic.",
      systemPrompt: "You handle operations.",
      skills: ["incident-notes"],
      capabilities: {
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
      },
    });
    expect(created.error).toBeUndefined();
    expect(created.result).toMatchObject({
      id: "ops",
      name: "Ops",
      enabled: true,
    });

    const listed = await c.rpc("agents.list");
    expect(
      (listed.result as { agents: Array<{ id: string }> }).agents.map((item) => item.id)
    ).toEqual(["cron", "ops", "primary"]);

    const got = await c.rpc("agents.get", { id: "ops" });
    expect(got.result).toMatchObject({ id: "ops", skills: ["incident-notes"] });

    const updated = await c.rpc("agents.update", {
      id: "ops",
      description: "Handles operations and alerts.",
    });
    expect(updated.result).toMatchObject({
      id: "ops",
      description: "Handles operations and alerts.",
    });

    const routes = await c.rpc("agents.routes.set", {
      rules: [
        {
          id: "ops-default",
          priority: 50,
          match: { default: true },
          targetAgentId: "ops",
          enabled: true,
        },
      ],
    });
    expect(routes.error).toBeUndefined();
    expect(
      (routes.result as { rules: Array<{ id: string }> }).rules.map((rule) => rule.id)
    ).toEqual(["ops-default"]);

    const listedRoutes = await c.rpc("agents.routes.list");
    expect(
      (listedRoutes.result as { rules: Array<{ id: string }> }).rules
    ).toHaveLength(1);

    const resolved = await c.rpc("agents.routes.resolve", {
      origin: "operator",
      topic: "status",
    });
    expect(resolved.error).toBeUndefined();
    expect(resolved.result).toMatchObject({
      ruleId: "ops-default",
      profile: { id: "ops" },
      decision: { immutable: true, targetAgentId: "ops" },
    });

    const deleted = await c.rpc("agents.delete", { id: "ops" });
    expect(deleted.error).toBeUndefined();
    const afterDelete = await c.rpc("agents.list");
    expect(
      (afterDelete.result as { agents: Array<{ id: string }> }).agents.map((item) => item.id)
    ).toEqual(["cron", "primary"]);

    const audit = new AuditLog(path.join(workspace!, "vanta.db"));
    expect(audit.listAll().some((entry) => entry.code === "AGENT_PROFILE_CREATED")).toBe(
      true
    );
    expect(audit.verifyChain().ok).toBe(true);
    audit.close();
  });

  it("does not fall back to primary when a routed agent is disabled or missing", async () => {
    const c = await startGateway();
    await c.rpc("agents.create", {
      id: "ops",
      name: "Ops",
      description: "Handles operations traffic.",
      systemPrompt: "You handle operations.",
    });
    await c.rpc("agents.routes.set", {
      rules: [
        {
          id: "ops-default",
          priority: 1,
          match: { default: true },
          targetAgentId: "ops",
          enabled: true,
        },
      ],
    });
    await c.rpc("agents.update", { id: "ops", enabled: false });
    const disabled = await c.rpc("agent.prompt", {
      sessionId: "route-disabled",
      prompt: "hello",
    });
    expect(disabled.error?.message).toMatch(/AGENT_DISABLED/);

    await c.rpc("agents.delete", { id: "ops" });
    const missing = await c.rpc("agent.prompt", {
      sessionId: "route-missing",
      prompt: "hello",
    });
    expect(missing.error?.message).toMatch(/AGENT_NOT_FOUND/);
  });

  it("fails closed when resolving a disabled or missing agent", async () => {
    const c = await startGateway();
    await c.rpc("agents.create", {
      id: "ops",
      name: "Ops",
      description: "Handles operations traffic.",
      systemPrompt: "You handle operations.",
    });
    await c.rpc("agents.routes.set", {
      rules: [
        {
          id: "ops-default",
          priority: 1,
          match: { default: true },
          targetAgentId: "ops",
          enabled: true,
        },
      ],
    });
    await c.rpc("agents.update", { id: "ops", enabled: false });

    const disabled = await c.rpc("agents.routes.resolve", { origin: "operator" });
    expect(disabled.error?.message).toMatch(/AGENT_DISABLED/);

    await c.rpc("agents.delete", { id: "ops" });
    const missing = await c.rpc("agents.routes.resolve", { origin: "operator" });
    expect(missing.error?.message).toMatch(/AGENT_NOT_FOUND/);
  });

  it("round-trips agents.send and agents.messages list/get/ack", async () => {
    const c = await startGateway();
    await c.rpc("agents.create", {
      id: "alpha",
      name: "Alpha",
      description: "Sender agent.",
      systemPrompt: "Send work.",
      messaging: {
        allowSendTo: ["beta"],
        allowReceiveFrom: ["beta"],
      },
    });
    await c.rpc("agents.create", {
      id: "beta",
      name: "Beta",
      description: "Recipient agent.",
      systemPrompt: "Receive work.",
      messaging: {
        allowSendTo: ["alpha"],
        allowReceiveFrom: ["alpha"],
      },
    });

    const ticketRes = await fetch(`http://127.0.0.1:${handle!.port}/auth/ticket`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ agentId: "alpha" }),
    });
    expect(ticketRes.status).toBe(200);
    const ticketBody = (await ticketRes.json()) as { ticket: string };
    const scoped = await TestClient.connectTicket(handle!.port, ticketBody.ticket);
    for (const method of ["settings.setCapability", "settings.update", "agents.messages.list"]) {
      const denied = await scoped.rpc(method, { key: "vcs.remotePush", enabled: true });
      expect(denied.error?.message).toMatch(/agent-scoped/);
    }
    const spoof = await scoped.rpc("agents.send", {
      agentId: "beta",
      toAgentId: "alpha",
      payload: { text: "spoof" },
    });
    expect(spoof.error?.message).toMatch(/cannot override the bound agentId/);
    scoped.close();

    const sent = await c.rpc("agents.send", {
      agentId: "alpha",
      toAgentId: "beta",
      payload: { text: "handoff" },
    });
    expect(sent.error).toBeUndefined();
    expect(sent.result).toMatchObject({
      fromAgentId: "alpha",
      toAgentId: "beta",
      origin: "agent:alpha",
      status: "queued",
      hopDepth: 1,
    });
    const messageId = (sent.result as { id: string }).id;

    const listed = await c.rpc("agents.messages.list", { agentId: "beta" });
    expect(listed.error).toBeUndefined();
    expect(
      (listed.result as { messages: Array<{ id: string }> }).messages.map((item) => item.id)
    ).toEqual([messageId]);

    const got = await c.rpc("agents.messages.get", { id: messageId });
    expect(got.result).toMatchObject({ id: messageId, origin: "agent:alpha" });

    const acked = await c.rpc("agents.messages.ack", {
      id: messageId,
      agentId: "beta",
    });
    expect(acked.result).toMatchObject({ id: messageId, status: "delivered" });

    const spoofed = await c.rpc("agents.send", {
      agentId: "alpha",
      toAgentId: "beta",
      payload: "spoof",
      origin: "user",
    });
    expect(spoofed.error?.message).toMatch(/AGENT_ORIGIN_SPOOF_DENIED/);
  });
});
