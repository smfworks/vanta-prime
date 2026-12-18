import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createGateway } from "@vanta-prime/gateway";
import {
  WebSocketGatewayClient,
  createAcpServer,
  type AcpGatewayClient,
} from "../acp.js";

function makeServer(gateway: AcpGatewayClient) {
  const lines: string[] = [];
  const server = createAcpServer({
    gateway,
    write: (line) => lines.push(line),
  });
  return {
    server,
    lines,
    parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

function fakeGateway(result: unknown = { output: "Grounded answer." }) {
  const request = vi.fn(async () => result);
  const gateway: AcpGatewayClient = { request, close: vi.fn() };
  return { gateway, request };
}

describe("ACP stdio server", () => {
  it("responds to initialize with SMF Works agent info", async () => {
    const { gateway } = fakeGateway();
    const { server, parsed } = makeServer(gateway);
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    );
    const out = parsed();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Vanta Prime", vendor: "SMF Works" },
      },
    });
  });

  it("creates sessions and forwards prompts to the gateway, streaming a chunk", async () => {
    const { gateway, request } = fakeGateway({ output: "Cited answer [SRC-001]." });
    const { server, parsed } = makeServer(gateway);

    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/tmp" } })
    );
    const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
    expect(sessionId).toMatch(/^vp_sess_/);

    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: {
          sessionId,
          prompt: [{ type: "text", text: "How long are records kept?" }],
        },
      })
    );

    expect(request).toHaveBeenCalledWith("agent.prompt", {
      sessionId,
      agentId: "acp",
      prompt: "How long are records kept?",
    });

    const out = parsed();
    const update = out.find((m) => m.method === "session/update");
    expect(update).toMatchObject({
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Cited answer [SRC-001]." },
        },
      },
    });
    const final = out.find((m) => m.id === 2);
    expect(final?.result).toEqual({ stopReason: "end_turn" });
  });

  it("returns cancelled without a chunk when session/cancel arrives mid-prompt", async () => {
    let resolveRequest: ((value: unknown) => void) | undefined;
    const request = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          resolveRequest = resolve;
        })
    );
    const { server, parsed } = makeServer({ request, close: vi.fn() });

    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
    );
    const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;

    const promptPromise = server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "hi" }] },
      })
    );
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })
    );
    resolveRequest?.({ output: "late answer" });
    await promptPromise;

    const out = parsed();
    expect(out.some((m) => m.method === "session/update")).toBe(false);
    expect(out.find((m) => m.id === 2)?.result).toEqual({ stopReason: "cancelled" });
  });

  it("returns JSON-RPC errors for bad JSON, unknown methods and unknown sessions", async () => {
    const { gateway } = fakeGateway();
    const { server, parsed } = makeServer(gateway);

    await server.handleLine("{not json");
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "nope/method", params: {} })
    );
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "session/prompt",
        params: { sessionId: "missing", prompt: [] },
      })
    );

    const out = parsed();
    expect(out[0]).toMatchObject({ id: null, error: { code: -32700 } });
    expect(out[1]).toMatchObject({ id: 5, error: { code: -32601 } });
    expect(out[2]).toMatchObject({ id: 6, error: { code: -32602 } });
  });

  it("surfaces gateway failures as -32603", async () => {
    const request = vi.fn(async () => {
      throw new Error("gateway offline");
    });
    const { server, parsed } = makeServer({ request, close: vi.fn() });
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
    );
    const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "hi" }] },
      })
    );
    expect(parsed()[1]).toMatchObject({
      id: 2,
      error: { code: -32603, message: "gateway offline" },
    });
  });
});

describe("WebSocketGatewayClient", () => {
  it("round-trips JSON-RPC requests against a real gateway", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-gw-"));
    const token = "acp-test-token-0123456789";
    const handle = await createGateway({
      workspaceRoot: workspace,
      token,
      host: "127.0.0.1",
      port: 0,
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    try {
      const status = (await client.request("system.status")) as {
        posture: string;
      };
      expect(status.posture).toBe("default-off");
      const ping = (await client.request("ping")) as { pong: boolean };
      expect(ping.pong).toBe(true);
    } finally {
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("rejects requests when the token is wrong", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-gw2-"));
    const handle = await createGateway({
      workspaceRoot: workspace,
      token: "right-token-0123456789",
      host: "127.0.0.1",
      port: 0,
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=wrong-token-0123456789`
    );
    try {
      await expect(client.request("ping")).rejects.toThrow();
    } finally {
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
