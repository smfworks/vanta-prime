import { BotClient } from "./botClient.js";
export type GatewayEventHandler = (
  event: string,
  params: Record<string, unknown>
) => void;

interface RpcResponse {
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
  method?: string;
  params?: Record<string, unknown>;
}

interface TicketResponse {
  ticket?: string;
  expiresAt?: string;
}

export const DEFAULT_GATEWAY_PORT = 18789;
export const GATEWAY_ADDRESS_KEY = "vp_gateway_address";
const CONNECT_TIMEOUT_MS = 10_000;

export type GatewayErrorKind =
  /** The gateway answered and refused the token. */
  | "unauthorized"
  /** The gateway answered and refused this page's origin. */
  | "forbidden"
  /** No usable answer: gateway down, wrong address, or blocked by CORS. */
  | "unreachable"
  /** An established connection closed. */
  | "closed";

export class GatewayConnectionError extends Error {
  constructor(
    readonly kind: GatewayErrorKind,
    message: string
  ) {
    super(message);
    this.name = "GatewayConnectionError";
  }
}

export function isConnectionClosed(err: unknown): boolean {
  return err instanceof GatewayConnectionError && err.kind === "closed";
}

/** Accepts host:port, http(s):// or ws(s):// and returns an HTTP origin, or null. */
export function normalizeGatewayAddress(input: string): string | null {
  const trimmed = input.trim();
  // Some browsers percent-encode spaces in hostnames instead of rejecting them.
  if (!trimmed || /\s/.test(trimmed)) return null;
  const withScheme = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(withScheme.replace(/^ws(s?):/i, "http$1:"));
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname ? url.origin : null;
  } catch {
    return null;
  }
}

export function isLocalGateway(httpBase: string): boolean {
  try {
    const { hostname } = new URL(httpBase);
    return (
      hostname === "localhost" || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname)
    );
  } catch {
    return false;
  }
}

/** The gateway adds this marker to the console page it serves. */
export function isServedByGateway(page: Pick<Document, "querySelector">): boolean {
  return page.querySelector('meta[name="vanta-served-by"][content="gateway"]') !== null;
}

/** An address the operator saved wins over build-time and page-derived defaults. */
export function resolveGatewayHttpBase(input: {
  hostname: string;
  injectedPort: number | null;
  /** This page's origin, when the gateway itself served the page. */
  servedOrigin?: string | null;
  configured?: string;
  saved?: string | null;
}): string {
  const saved = input.saved ? normalizeGatewayAddress(input.saved) : null;
  if (saved) return saved;
  if (input.injectedPort !== null) {
    return `http://${input.hostname}:${input.injectedPort}`;
  }
  if (input.servedOrigin) return input.servedOrigin;
  const configured = input.configured ? normalizeGatewayAddress(input.configured) : null;
  return configured ?? `http://${input.hostname}:${DEFAULT_GATEWAY_PORT}`;
}

export function readSavedGatewayAddress(): string | null {
  try {
    return window.localStorage.getItem(GATEWAY_ADDRESS_KEY);
  } catch {
    return null;
  }
}

export function saveGatewayAddress(httpBase: string): void {
  try {
    window.localStorage.setItem(GATEWAY_ADDRESS_KEY, httpBase);
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
}

function websocketUrlForTicket(httpBase: string, ticket: string): string {
  const url = new URL(httpBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/";
  url.search = "";
  url.searchParams.set("ticket", ticket);
  return url.toString();
}

/**
 * WebSocket JSON-RPC 2.0 client for the Vanta Prime Gateway control plane.
 * The long-lived operator token is exchanged for a single-use ticket and is
 * never placed on the WebSocket URL.
 */
export class GatewayClient {
  readonly bots: BotClient;
  private ws?: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  private handlers = new Set<GatewayEventHandler>();
  private closeHandlers = new Set<() => void>();
  private connecting?: Promise<void>;
  private disposed = false;

  constructor(
    private readonly httpBase: string,
    private readonly token: string
  ) { this.bots = new BotClient(httpBase, token); }

  onEvent(handler: GatewayEventHandler): void {
    this.handlers.add(handler);
  }

  /** Fires when an open connection drops, but not after close(). */
  onClose(handler: () => void): void {
    this.closeHandlers.add(handler);
  }

  private unreachable(): GatewayConnectionError {
    return new GatewayConnectionError(
      "unreachable",
      `Couldn't reach the gateway at ${this.httpBase}.`
    );
  }

  private async fetchTicket(): Promise<string> {
    let response: Response;
    try {
      response = await fetch(`${this.httpBase.replace(/\/$/, "")}/auth/ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
    } catch {
      // Browsers report refused connections and CORS denials the same way.
      throw this.unreachable();
    }
    if (response.status === 401) {
      throw new GatewayConnectionError("unauthorized", "The gateway rejected this token (401).");
    }
    if (response.status === 403) {
      throw new GatewayConnectionError(
        "forbidden",
        `The gateway at ${this.httpBase} refused this page (403).`
      );
    }
    if (!response.ok) {
      throw new GatewayConnectionError(
        "unreachable",
        `The gateway at ${this.httpBase} answered with HTTP ${response.status}.`
      );
    }
    const body = (await response.json().catch(() => ({}))) as TicketResponse;
    if (typeof body.ticket !== "string" || body.ticket.length === 0) {
      throw new GatewayConnectionError(
        "unreachable",
        `The server at ${this.httpBase} did not answer like a Vanta Prime gateway.`
      );
    }
    return body.ticket;
  }

  async connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return;
    this.connecting ??= this.openSocket().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async openSocket(): Promise<void> {
    const ticket = await this.fetchTicket();
    if (this.disposed) throw new GatewayConnectionError("closed", "Connection cancelled.");
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(websocketUrlForTicket(this.httpBase, ticket));
      let opened = false;
      const timer = setTimeout(() => {
        reject(this.unreachable());
        ws.close();
      }, CONNECT_TIMEOUT_MS);
      this.ws = ws;
      ws.onopen = () => {
        opened = true;
        void this.bots.discover();
        clearTimeout(timer);
        resolve();
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (this.ws === ws) this.ws = undefined;
        if (!opened) {
          reject(this.unreachable());
          return;
        }
        for (const [, call] of this.pending) {
          call.reject(new GatewayConnectionError("closed", "The gateway connection closed."));
        }
        this.pending.clear();
        if (!this.disposed) for (const handler of this.closeHandlers) handler();
      };
      ws.onmessage = (ev: MessageEvent) => this.handleMessage(ev);
    });
  }

  private handleMessage(ev: MessageEvent): void {
    let msg: RpcResponse;
    try {
      msg = JSON.parse(String(ev.data)) as RpcResponse;
    } catch {
      return;
    }
    if (typeof msg.id === "number" && this.pending.has(msg.id)) {
      const call = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) call.reject(new Error(msg.error.message));
      else call.resolve(msg.result);
      return;
    }
    if (msg.method === "event" && msg.params && typeof msg.params.event === "string") {
      for (const handler of this.handlers) handler(msg.params.event, msg.params);
    }
  }

  /** Requests never reconnect on their own; the connection supervisor owns that. */
  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new GatewayConnectionError("closed", "The gateway is not connected.");
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.disposed = true;
    this.ws?.close();
    this.ws = undefined;
  }
}
