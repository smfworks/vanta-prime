import crypto from "node:crypto";
import readline from "node:readline";
import type { Readable } from "node:stream";
import WebSocket from "ws";

export const ACP_PROTOCOL_VERSION = 1;
export const ACP_AGENT_INFO = {
  name: "Vanta Prime",
  version: "0.1.0",
  vendor: "SMF Works",
};

export interface AcpGatewayClient {
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): void;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Minimal JSON-RPC 2.0 client for the Vanta Prime Gateway WebSocket control
 * plane. Authentication is carried by the URL token query parameter.
 */
export class WebSocketGatewayClient implements AcpGatewayClient {
  private ws?: WebSocket;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private connecting?: Promise<void>;
  private closed = false;

  constructor(private readonly url: string) {}

  private connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.connecting) return this.connecting;

    this.connecting = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url, "vanta.acp", {
        headers: { "X-Vanta-Caller": "acp" },
      });
      this.ws = ws;

      ws.on("open", () => resolve());
      ws.on("message", (raw) => {
        let msg: {
          id?: number | string | null;
          result?: unknown;
          error?: { code?: number; message?: string };
        };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const call = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) {
            call.reject(new Error(msg.error.message ?? "Gateway error"));
          } else {
            call.resolve(msg.result);
          }
        }
      });
      ws.on("error", (err) => {
        if (this.connecting) {
          this.connecting = undefined;
        }
        reject(err);
      });
      ws.on("close", () => {
        this.connecting = undefined;
        for (const [, call] of this.pending) {
          call.reject(new Error("Gateway connection closed"));
        }
        this.pending.clear();
        if (!this.closed) {
          this.ws = undefined;
        }
      });
    });

    return this.connecting;
  }

  async request(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    await this.connect();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Gateway is not connected");
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws!.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
    this.ws = undefined;
    for (const [, call] of this.pending) {
      call.reject(new Error("Gateway client closed"));
    }
    this.pending.clear();
  }
}

interface SessionState {
  cwd: string;
  canceled: boolean;
}

interface AcpRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

export interface AcpServer {
  handleLine(line: string): Promise<void>;
  attachStream(input: Readable): { close(): void };
}

export interface AcpServerOptions {
  gateway: AcpGatewayClient;
  /** Writes one JSON-RPC line (without trailing newline). */
  write: (line: string) => void;
}

interface GatewayPromptResult {
  output?: string;
  regulatoryPassed?: boolean;
  blockedTools?: Array<{ toolName: string; code: string; reason: string }>;
  cancelled?: boolean;
  stopReason?: string;
}

/**
 * Agent Client Protocol v1 server over newline-delimited JSON-RPC 2.0.
 * stdout carries protocol messages only; diagnostics belong on stderr.
 */
export function createAcpServer(options: AcpServerOptions): AcpServer {
  const sessions = new Map<string, SessionState>();
  let chain: Promise<void> = Promise.resolve();

  function send(payload: Record<string, unknown>): void {
    options.write(JSON.stringify({ jsonrpc: "2.0", ...payload }));
  }

  function sendResult(id: string | number | null | undefined, result: unknown): void {
    if (id === undefined) return;
    send({ id, result });
  }

  function sendError(
    id: string | number | null | undefined,
    code: number,
    message: string
  ): void {
    send({ id: id ?? null, error: { code, message } });
  }

  function sendUpdate(
    sessionId: string,
    sessionUpdate: string,
    data: Record<string, unknown>
  ): void {
    send({
      method: "session/update",
      params: { sessionId, update: { sessionUpdate, ...data } },
    });
  }

  async function handleRequest(req: AcpRequest): Promise<void> {
    const { id, method, params = {} } = req;

    if (method === "initialize") {
      sendResult(id, {
        protocolVersion: ACP_PROTOCOL_VERSION,
        agentInfo: ACP_AGENT_INFO,
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { embeddedContext: true },
        },
      });
      return;
    }

    if (method === "session/new") {
      const sessionId = `vp_sess_${crypto.randomBytes(6).toString("hex")}`;
      const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
      sessions.set(sessionId, { cwd, canceled: false });
      sendResult(id, { sessionId });
      return;
    }

    if (method === "session/cancel") {
      const sessionId = String(params.sessionId ?? "");
      const sess = sessions.get(sessionId);
      if (sess) sess.canceled = true;
      if (sessionId) {
        try {
          await options.gateway.request("agent.cancel", { sessionId });
        } catch (err: unknown) {
          console.error(
            "[Vanta ACP] agent.cancel failed:",
            err instanceof Error ? err.message : err
          );
        }
      }
      if (id !== undefined) sendResult(id, {});
      return;
    }

    if (method === "session/prompt") {
      const sessionId = String(params.sessionId ?? "");
      const sess = sessions.get(sessionId);
      if (!sess) {
        sendError(id, -32602, `Unknown sessionId: ${sessionId}`);
        return;
      }

      sess.canceled = false;
      const promptBlocks = Array.isArray(params.prompt)
        ? (params.prompt as Array<{ type?: string; text?: string }>)
        : [];
      const userText = promptBlocks
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("\n");

      let result: GatewayPromptResult;
      try {
        result = (await options.gateway.request("agent.prompt", {
          sessionId,
          agentId: "acp",
          prompt: userText,
        })) as GatewayPromptResult;
      } catch (err: unknown) {
        sendError(
          id,
          -32603,
          err instanceof Error ? err.message : "Gateway request failed"
        );
        return;
      }

      const cancelled =
        sess.canceled ||
        result?.cancelled === true ||
        result?.stopReason === "cancelled";
      const output = result?.output ?? "";
      if (!cancelled) {
        sendUpdate(sessionId, "agent_message_chunk", {
          content: { type: "text", text: output },
        });
      }

      const stopReason = cancelled
        ? "cancelled"
        : result?.stopReason === "iteration_limit"
          ? "iteration_limit"
          : "end_turn";
      sendResult(id, { stopReason });
      return;
    }

    if (id !== undefined) {
      sendError(id, -32601, `Method not found: ${String(method)}`);
    }
  }

  async function handleLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: AcpRequest;
    try {
      parsed = JSON.parse(trimmed) as AcpRequest;
    } catch {
      sendError(null, -32700, "Parse error: invalid JSON");
      return;
    }
    if (!parsed || typeof parsed !== "object" || typeof parsed.method !== "string") {
      sendError(parsed?.id ?? null, -32600, "Invalid Request");
      return;
    }
    const params =
      parsed.params && typeof parsed.params === "object"
        ? parsed.params
        : {};
    await handleRequest({ ...parsed, params });
  }

  function attachStream(input: Readable): { close(): void } {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      let isCancel = false;
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed) as { method?: unknown };
          isCancel = parsed?.method === "session/cancel";
        } catch {
          isCancel = false;
        }
      }
      // session/cancel must run while a prompt is in flight; do not queue it
      // behind the serialized request chain.
      if (isCancel) {
        void handleLine(line).catch((err: unknown) => {
          console.error(
            "[Vanta ACP] handler error:",
            err instanceof Error ? err.message : err
          );
        });
        return;
      }
      chain = chain
        .then(() => handleLine(line))
        .catch((err: unknown) => {
          console.error(
            "[Vanta ACP] handler error:",
            err instanceof Error ? err.message : err
          );
        });
    });
    return { close: () => rl.close() };
  }

  return { handleLine, attachStream };
}
