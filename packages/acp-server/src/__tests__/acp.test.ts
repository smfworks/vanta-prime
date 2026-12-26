import { enableCapability } from "./operatorClient.js";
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
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { embeddedContext: true },
        },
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

  it("returns cancelled and emits a cancellation update when session/cancel arrives mid-prompt", async () => {
    let resolveRequest: ((value: unknown) => void) | undefined;
    const request = vi.fn((method: string) => {
      if (method === "agent.cancel") {
        return Promise.resolve({ cancelled: true, sessionId: "ignored" });
      }
      return new Promise<unknown>((resolve) => {
        resolveRequest = resolve;
      });
    });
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

    expect(request).toHaveBeenCalledWith("agent.cancel", { sessionId });
    const out = parsed();
    const cancelUpdate = out.find((m) => {
      if (m.method !== "session/update") return false;
      const update = (m.params as { update?: { sessionUpdate?: string; status?: string } })
        .update;
      return update?.status === "cancelled" || update?.sessionUpdate === "agent_message_chunk";
    });
    expect(cancelUpdate).toBeTruthy();
    expect(out.find((m) => m.id === 2)?.result).toEqual({ stopReason: "cancelled" });
  });

  it("forwards session/cancel to gateway agent.cancel", async () => {
    const { gateway, request } = fakeGateway({ cancelled: true, sessionId: "s" });
    const { server, parsed } = makeServer(gateway);
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
    );
    const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/cancel",
        params: { sessionId },
      })
    );
    expect(request).toHaveBeenCalledWith("agent.cancel", { sessionId });
    expect(parsed().find((m) => m.id === 3)?.result).toEqual({});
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

  it("stamps acp on gateway audit events and ignores spoofed agentId params", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-origin-"));
    const token = "acp-origin-token-0123456789";
    fs.writeFileSync(path.join(workspace, "note.txt"), "from acp\n");
    let round = 0;
    const handle = await createGateway({
      workspaceRoot: workspace,
      token,
      host: "127.0.0.1",
      port: 0,
      model: "mock-model",
      provider: {
        id: "mock",
        async complete() {
          if (round++ % 2 === 0) {
            return {
              content: "",
              toolCalls: [
                { id: "tc-acp", name: "fs_read", arguments: { path: "note.txt" } },
              ],
            };
          }
          return { content: "acp read complete", toolCalls: [] };
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      const capability = {
        key: "filesystem.readWorkspace",
        enabled: true,
        approval: "allow",
      } as const;
      await expect(client.request("audit.migrateAnchor", { expectedCount: 0 })).rejects.toThrow(/operator-only/);
      await expect(client.request("settings.setCapability", capability)).rejects.toThrow(/operator-only/);
      await enableCapability(handle.port, token, capability);
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: {
            sessionId,
            prompt: [{ type: "text", text: "read note" }],
          },
        })
      );

      const spoof = (await client.request("agent.prompt", {
        sessionId: "acp-spoof-session",
        prompt: "read note again",
        agentId: "cron",
      })) as { output?: string };
      expect(spoof.output).toBe("acp read complete");

      const idleCancel = (await client.request("agent.cancel", {
        sessionId,
      })) as { cancelled: boolean; sessionId: string };
      expect(idleCancel).toEqual({ cancelled: false, sessionId });

      const tail = (await client.request("audit.tail", { limit: 50 })) as {
        events: Array<{ sessionId: string; agentId: string }>;
      };
      const acpEvents = tail.events.filter(
        (event) =>
          event.sessionId === sessionId || event.sessionId === "acp-spoof-session"
      );
      expect(acpEvents.length).toBeGreaterThan(0);
      expect(
        acpEvents.every((event) => event.agentId === "acp" || event.agentId === "primary")
      ).toBe(true);
      expect(acpEvents.some((event) => event.agentId === "cron")).toBe(false);

      const verify = (await client.request("audit.verify")) as { ok: boolean };
      expect(verify.ok).toBe(true);
    } finally {
      client.close();
      await handle.close();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("cancels an in-flight gateway turn when session/cancel is received", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-acp-cancel-"));
    const token = "acp-cancel-token-0123456789";
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const handle = await createGateway({
      workspaceRoot: workspace,
      token,
      host: "127.0.0.1",
      port: 0,
      model: "mock-model",
      provider: {
        id: "mock",
        complete(req) {
          started?.();
          return new Promise((_resolve, reject) => {
            const abort = (): void => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            };
            if (req.signal?.aborted) {
              abort();
              return;
            }
            req.signal?.addEventListener("abort", abort, { once: true });
          });
        },
      },
    });
    const client = new WebSocketGatewayClient(
      `ws://127.0.0.1:${handle.port}/?token=${token}`
    );
    const { server, parsed } = makeServer(client);
    try {
      await server.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} })
      );
      const sessionId = (parsed()[0].result as { sessionId: string }).sessionId;
      const promptPromise = server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "session/prompt",
          params: { sessionId, prompt: [{ type: "text", text: "hang" }] },
        })
      );
      await startedPromise;
      await server.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "session/cancel",
          params: { sessionId },
        })
      );
      await Promise.race([
        promptPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("ACP prompt did not settle after cancel")), 2000)
        ),
      ]);
      const final = parsed().find((m) => m.id === 2);
      expect(final?.result).toEqual({ stopReason: "cancelled" });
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
