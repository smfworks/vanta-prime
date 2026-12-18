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

/**
 * WebSocket JSON-RPC 2.0 client for the Vanta Prime Gateway control plane.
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

  constructor(private readonly url: string) {}

  onEvent(handler: GatewayEventHandler): void {
    this.handlers.add(handler);
  }

  async connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;

    this.connecting = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url);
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

    return this.connecting;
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
  }
}
