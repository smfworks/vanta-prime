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

export type AcpGatewayEventHandler = (
  event: string,
  params: Record<string, unknown>
) => void;

export interface AcpGatewayClient {
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): void;
  onEvent?(handler: AcpGatewayEventHandler): () => void;
  connect?(): Promise<void>;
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
  private readonly eventHandlers = new Set<AcpGatewayEventHandler>();

  constructor(private readonly url: string) {}

  onEvent(handler: AcpGatewayEventHandler): () => void {
    this.eventHandlers.add(handler);
    void this.connect().catch(() => undefined);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }

  connect(): Promise<void> {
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
          method?: unknown;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { code?: number; message?: string };
        };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (msg.method === "event" && msg.params && typeof msg.params === "object") {
          const event = typeof msg.params.event === "string" ? msg.params.event : "";
          if (event) {
            for (const handler of this.eventHandlers) {
              handler(event, msg.params);
            }
          }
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

interface PendingPermission {
  approvalId: string;
  settle: (approved: boolean) => void;
}

interface SessionState {
  cwd: string;
  canceled: boolean;
  abort?: AbortController;
  streamedText: boolean;
  promptActive: boolean;
  pendingPermissions: Map<string | number, PendingPermission>;
}

interface AcpRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface AcpServer {
  handleLine(line: string): Promise<void>;
  attachStream(input: Readable): { close(): void };
  close(): void;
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
  verifications?: Array<{
    toolName: string;
    status: string;
    proposalId?: string;
    reasons?: string[];
  }>;
}

interface ApprovalRecord {
  id: string;
  toolName: string;
  args?: Record<string, unknown>;
  summary?: string;
  sessionId?: string;
  agentId?: string;
  diffPreview?: string;
  argsSha256?: string;
}

interface TranscriptPage {
  sessionId: string;
  entries: Array<{ role: string; content: string; toolName?: string }>;
  total: number;
}

const ALLOW_OPTION_IDS = new Set(["allow_once", "approve", "allow"]);
const REJECT_OPTION_IDS = new Set(["reject", "reject_once", "deny", "cancel"]);

function sha256Json(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value ?? {})).digest("hex");
}

function isAllowDecision(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const outcome = (result as { outcome?: unknown }).outcome;
  if (!outcome || typeof outcome !== "object") return false;
  const body = outcome as { outcome?: unknown; optionId?: unknown };
  if (body.outcome === "cancelled") return false;
  if (body.outcome !== "selected") return false;
  const optionId = typeof body.optionId === "string" ? body.optionId : "";
  if (REJECT_OPTION_IDS.has(optionId)) return false;
  return ALLOW_OPTION_IDS.has(optionId);
}

/**
 * Agent Client Protocol v1 server over newline-delimited JSON-RPC 2.0.
 * stdout carries protocol messages only; diagnostics belong on stderr.
 */
export function createAcpServer(options: AcpServerOptions): AcpServer {
  const sessions = new Map<string, SessionState>();
  let chain: Promise<void> = Promise.resolve();
  let nextClientRequestId = 1;
  let closed = false;
  const clientWaiters = new Map<
    string | number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();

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

  function newSessionState(cwd: string): SessionState {
    return {
      cwd,
      canceled: false,
      streamedText: false,
      promptActive: false,
      pendingPermissions: new Map(),
    };
  }

  async function denyApproval(approvalId: string): Promise<void> {
    try {
      await options.gateway.request("approval.respond", {
        id: approvalId,
        approved: false,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/already resolved/i.test(message)) {
        console.error("[Vanta ACP] approval deny failed:", message);
      }
    }
  }

  async function settlePendingPermissions(
    sess: SessionState,
    approved: boolean
  ): Promise<void> {
    const pending = [...sess.pendingPermissions.entries()];
    sess.pendingPermissions.clear();
    for (const [requestId, permission] of pending) {
      const waiter = clientWaiters.get(requestId);
      if (waiter) {
        clientWaiters.delete(requestId);
        waiter.resolve({ outcome: { outcome: "cancelled" } });
      }
      permission.settle(approved);
      if (!approved) {
        await denyApproval(permission.approvalId);
      }
    }
  }

  async function respondToApproval(
    approvalId: string,
    approved: boolean
  ): Promise<boolean> {
    try {
      await options.gateway.request("approval.respond", {
        id: approvalId,
        approved,
      });
      return approved;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/already resolved/i.test(message)) {
        console.error("[Vanta ACP] approval.respond failed:", message);
      }
      if (approved) {
        await denyApproval(approvalId);
      }
      return false;
    }
  }

  async function bridgePermission(approval: ApprovalRecord): Promise<void> {
    const sessionId = approval.sessionId ?? "";
    const sess = sessions.get(sessionId);
    if (!sess || !sess.promptActive) return;
    if (approval.agentId && approval.agentId !== "acp") return;
    if (sess.canceled || sess.abort?.signal.aborted || closed) {
      await denyApproval(approval.id);
      return;
    }

    const argsSha256 =
      typeof approval.argsSha256 === "string" && approval.argsSha256.length > 0
        ? approval.argsSha256
        : sha256Json(approval.args ?? {});
    const diffPreview =
      typeof approval.diffPreview === "string" ? approval.diffPreview : undefined;
    const requestId = `acp_req_${nextClientRequestId++}`;
    sess.pendingPermissions.set(requestId, {
      approvalId: approval.id,
      settle: () => undefined,
    });

    const responsePromise = new Promise<unknown>((resolve, reject) => {
      clientWaiters.set(requestId, { resolve, reject });
      send({
        id: requestId,
        method: "session/request_permission",
        params: {
          sessionId,
          approvalId: approval.id,
          argsSha256,
          summary: approval.summary ?? approval.toolName,
          diffPreview,
          toolCall: {
            toolCallId: approval.id,
            title: approval.summary ?? approval.toolName,
            name: approval.toolName,
            status: "pending",
            rawInput: {
              ...(approval.args ?? {}),
              approvalId: approval.id,
              argsSha256,
            },
            content: diffPreview
              ? [{ type: "content", content: { type: "text", text: diffPreview } }]
              : [],
          },
          options: [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    });

    const abortPromise = new Promise<unknown>((resolve) => {
      const onAbort = (): void => resolve({ outcome: { outcome: "cancelled" } });
      if (sess.abort?.signal.aborted || sess.canceled || closed) {
        onAbort();
        return;
      }
      sess.abort?.signal.addEventListener("abort", onAbort, { once: true });
    });

    let approved = false;
    try {
      const result = await Promise.race([responsePromise, abortPromise]);
      approved = isAllowDecision(result);
    } catch {
      approved = false;
    } finally {
      clientWaiters.delete(requestId);
      sess.pendingPermissions.delete(requestId);
    }

    if (sess.canceled || sess.abort?.signal.aborted || closed) {
      approved = false;
    }
    await respondToApproval(approval.id, approved);
  }

  function handleGatewayEvent(
    event: string,
    params: Record<string, unknown>
  ): void {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const sess = sessionId ? sessions.get(sessionId) : undefined;

    if (event === "agent.delta" && sess?.promptActive && !sess.canceled) {
      const delta = typeof params.delta === "string" ? params.delta : "";
      if (!delta) return;
      sess.streamedText = true;
      sendUpdate(sessionId, "agent_message_chunk", {
        content: { type: "text", text: delta },
      });
      return;
    }

    if (event === "agent.tool" && sess?.promptActive) {
      const toolCallId =
        typeof params.toolCallId === "string" ? params.toolCallId : "tool";
      const toolName = typeof params.toolName === "string" ? params.toolName : "tool";
      const phase = typeof params.phase === "string" ? params.phase : "";
      if (phase === "start") {
        sendUpdate(sessionId, "tool_call", {
          toolCallId,
          title: toolName,
          name: toolName,
          status: "pending",
          rawInput: params.args ?? {},
        });
        return;
      }
      if (phase === "progress") {
        sendUpdate(sessionId, "tool_call_update", {
          toolCallId,
          title: toolName,
          name: toolName,
          status: "in_progress",
        });
        return;
      }
      if (phase === "result") {
        const failed = typeof params.error === "string" && params.error.length > 0;
        sendUpdate(sessionId, "tool_call_update", {
          toolCallId,
          title: toolName,
          name: toolName,
          status: failed ? "failed" : "completed",
          rawOutput: failed ? params.error : params.result,
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: String(failed ? params.error : params.result ?? ""),
              },
            },
          ],
        });
      }
      return;
    }

    if (event === "agent.verdict" && sess?.promptActive) {
      const toolName = typeof params.toolName === "string" ? params.toolName : "tool";
      const status = typeof params.status === "string" ? params.status : "unknown";
      sendUpdate(sessionId, "tool_call_update", {
        toolCallId:
          typeof params.proposalId === "string" ? params.proposalId : `verify_${toolName}`,
        title: `Verification ${status}: ${toolName}`,
        name: toolName,
        status: status === "pass" || status === "repaired" ? "completed" : "failed",
        rawOutput: {
          verification: status,
          reasons: params.reasons ?? [],
          evidenceSha256: params.evidenceSha256,
        },
      });
      return;
    }

    if (event === "approval.requested") {
      const approval = params.approval as ApprovalRecord | undefined;
      if (!approval || typeof approval.id !== "string") return;
      if (closed) {
        if (!approval.sessionId || sessions.has(approval.sessionId)) {
          void denyApproval(approval.id);
        }
        return;
      }
      void bridgePermission(approval).catch((err: unknown) => {
        console.error(
          "[Vanta ACP] permission bridge failed:",
          err instanceof Error ? err.message : err
        );
      });
    }
  }

  const unsubscribe = options.gateway.onEvent?.(handleGatewayEvent);
  void options.gateway.connect?.().catch(() => undefined);

  async function cancelSession(sessionId: string): Promise<void> {
    const sess = sessions.get(sessionId);
    if (sess) {
      sess.canceled = true;
      sess.abort?.abort();
      await settlePendingPermissions(sess, false);
    }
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
  }

  async function handleClientResponse(req: AcpRequest): Promise<void> {
    if (req.id === undefined || req.id === null) return;
    const waiter = clientWaiters.get(req.id);
    if (!waiter) return;
    clientWaiters.delete(req.id);
    if (req.error) {
      waiter.reject(new Error(req.error.message ?? "Client request failed"));
      return;
    }
    waiter.resolve(req.result);
  }

  async function handleRequest(req: AcpRequest): Promise<void> {
    const { id, method, params = {} } = req;

    if (method === "initialize") {
      sendResult(id, {
        protocolVersion: ACP_PROTOCOL_VERSION,
        agentInfo: ACP_AGENT_INFO,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { embeddedContext: true },
        },
      });
      return;
    }

    if (method === "session/new") {
      const sessionId = `vp_sess_${crypto.randomBytes(6).toString("hex")}`;
      const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
      sessions.set(sessionId, newSessionState(cwd));
      sendResult(id, { sessionId });
      return;
    }

    if (method === "session/load") {
      const sessionId = String(params.sessionId ?? "");
      if (!sessionId) {
        sendError(id, -32602, "sessionId is required.");
        return;
      }
      const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
      let page: TranscriptPage | undefined;
      try {
        page = (await options.gateway.request("sessions.get", {
          sessionId,
        })) as TranscriptPage;
      } catch (err: unknown) {
        sendError(
          id,
          -32602,
          err instanceof Error ? err.message : `Unknown sessionId: ${sessionId}`
        );
        return;
      }
      const known = sessions.has(sessionId) || (page?.total ?? 0) > 0;
      if (!known) {
        sendError(id, -32602, `Unknown sessionId: ${sessionId}`);
        return;
      }
      sessions.set(sessionId, newSessionState(cwd));
      for (const entry of page?.entries ?? []) {
        if (entry.role === "user") {
          sendUpdate(sessionId, "user_message_chunk", {
            content: { type: "text", text: entry.content },
          });
        } else if (entry.role === "assistant") {
          sendUpdate(sessionId, "agent_message_chunk", {
            content: { type: "text", text: entry.content },
          });
        } else if (entry.role === "tool") {
          const toolCallId = `replay_${crypto.randomBytes(4).toString("hex")}`;
          sendUpdate(sessionId, "tool_call", {
            toolCallId,
            title: entry.toolName ?? "tool",
            name: entry.toolName ?? "tool",
            status: "completed",
          });
          sendUpdate(sessionId, "tool_call_update", {
            toolCallId,
            status: "completed",
            rawOutput: entry.content,
          });
        }
      }
      sendResult(id, {});
      return;
    }

    if (method === "session/cancel") {
      const sessionId = String(params.sessionId ?? "");
      await cancelSession(sessionId);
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
      sess.streamedText = false;
      sess.promptActive = true;
      sess.abort = new AbortController();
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
        sess.promptActive = false;
        if (sess.canceled || sess.abort.signal.aborted) {
          sendUpdate(sessionId, "agent_message_chunk", {
            content: { type: "text", text: "Turn cancelled." },
            status: "cancelled",
          });
          sendResult(id, { stopReason: "cancelled" });
          return;
        }
        sendError(
          id,
          -32603,
          err instanceof Error ? err.message : "Gateway request failed"
        );
        return;
      }

      const cancelled =
        sess.canceled ||
        sess.abort.signal.aborted ||
        result?.cancelled === true ||
        result?.stopReason === "cancelled";
      if (cancelled) {
        await settlePendingPermissions(sess, false);
        sendUpdate(sessionId, "agent_message_chunk", {
          content: { type: "text", text: "Turn cancelled." },
          status: "cancelled",
        });
        sess.promptActive = false;
        sendResult(id, { stopReason: "cancelled" });
        return;
      }

      const output = result?.output ?? "";
      if (!sess.streamedText && output) {
        sendUpdate(sessionId, "agent_message_chunk", {
          content: { type: "text", text: output },
        });
      }
      if (Array.isArray(result?.verifications)) {
        for (const verification of result.verifications) {
          sendUpdate(sessionId, "tool_call_update", {
            toolCallId: verification.proposalId ?? `verify_${verification.toolName}`,
            title: `Verification ${verification.status}: ${verification.toolName}`,
            name: verification.toolName,
            status:
              verification.status === "pass" || verification.status === "repaired"
                ? "completed"
                : "failed",
            rawOutput: verification,
          });
        }
      }
      sendUpdate(sessionId, "agent_message_chunk", {
        content: { type: "text", text: "" },
        status: "completed",
      });

      const stopReason =
        result?.stopReason === "iteration_limit" ? "iteration_limit" : "end_turn";
      sess.promptActive = false;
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
    if (!parsed || typeof parsed !== "object") {
      sendError(null, -32600, "Invalid Request");
      return;
    }
    if (typeof parsed.method !== "string") {
      if (parsed.id !== undefined && ("result" in parsed || "error" in parsed)) {
        await handleClientResponse(parsed);
        return;
      }
      sendError(parsed?.id ?? null, -32600, "Invalid Request");
      return;
    }
    const params =
      parsed.params && typeof parsed.params === "object" ? parsed.params : {};
    await handleRequest({ ...parsed, params });
  }

  function isImmediateLine(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed) return false;
    try {
      const parsed = JSON.parse(trimmed) as AcpRequest;
      if (parsed?.method === "session/cancel") return true;
      return (
        typeof parsed?.method !== "string" &&
        parsed?.id !== undefined &&
        ("result" in (parsed ?? {}) || "error" in (parsed ?? {}))
      );
    } catch {
      return false;
    }
  }

  function attachStream(input: Readable): { close(): void } {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on("line", (line) => {
      // session/cancel and client permission responses must run while a prompt
      // is in flight; do not queue them behind the serialized request chain.
      if (isImmediateLine(line)) {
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
    rl.on("close", () => {
      close();
    });
    return { close: () => rl.close() };
  }

  function close(): void {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    for (const [sessionId, sess] of sessions) {
      sess.canceled = true;
      sess.abort?.abort();
      void settlePendingPermissions(sess, false);
      if (sess.promptActive) {
        void options.gateway.request("agent.cancel", { sessionId }).catch((err: unknown) => {
          console.error(
            "[Vanta ACP] agent.cancel failed:",
            err instanceof Error ? err.message : err
          );
        });
      }
    }
    for (const [, waiter] of clientWaiters) {
      waiter.resolve({ outcome: { outcome: "cancelled" } });
    }
    clientWaiters.clear();
  }

  return { handleLine, attachStream, close };
}
