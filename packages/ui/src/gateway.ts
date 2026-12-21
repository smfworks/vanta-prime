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

export function resolveGatewayHttpBase(input: {
  hostname: string;
  injectedPort: number | null;
  configured?: string;
}): string {
  if (input.injectedPort !== null) {
    return `http://${input.hostname}:${input.injectedPort}`;
  }
  if (input.configured) {
    try {
      const url = new URL(input.configured);
      if (url.protocol === "ws:") url.protocol = "http:";
      if (url.protocol === "wss:") url.protocol = "https:";
      return url.origin;
    } catch {
      return input.configured.replace(/\/$/, "");
    }
  }
  return `http://${input.hostname}:4110`;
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
  private ws?: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  private handlers = new Set<GatewayEventHandler>();
  private connecting?: Promise<void>;

  constructor(
    private readonly httpBase: string,
    private readonly token: string
  ) {}

  onEvent(handler: GatewayEventHandler): void {
    this.handlers.add(handler);
  }

  private async fetchTicket(): Promise<string> {
    const response = await fetch(`${this.httpBase.replace(/\/$/, "")}/auth/ticket`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
    });
    if (!response.ok) {
      throw new Error("Unable to reach the gateway");
    }
    const body = (await response.json()) as TicketResponse;
    if (typeof body.ticket !== "string" || body.ticket.length === 0) {
      throw new Error("Unable to reach the gateway");
    }
    return body.ticket;
  }

  async connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const ticket = await this.fetchTicket();
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(websocketUrlForTicket(this.httpBase, ticket));
        this.ws = ws;
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("Unable to reach the gateway"));
        ws.onclose = () => {
          this.connecting = undefined;
          this.ws = undefined;
          for (const [, call] of this.pending) {
            call.reject(new Error("Gateway connection closed"));
          }
          this.pending.clear();
        };
        ws.onmessage = (ev: MessageEvent) => {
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
          if (
            msg.method === "event" &&
            msg.params &&
            typeof msg.params.event === "string"
          ) {
            for (const handler of this.handlers) {
              handler(msg.params.event, msg.params);
            }
          }
        };
      });
    })();

    try {
      await this.connecting;
    } catch (err) {
      this.connecting = undefined;
      this.ws = undefined;
      throw err;
    }
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    await this.connect();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Gateway is not connected");
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.ws!.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  close(): void {
    this.ws?.close();
    this.ws = undefined;
    this.connecting = undefined;
  }
}
