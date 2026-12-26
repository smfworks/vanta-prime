import WebSocket from "ws";

interface RpcResponse {
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export class TestClient {
  readonly events: Array<{ method?: string; params?: Record<string, unknown> }> = [];
  private nextId = 1;
  private pending = new Map<number, (res: RpcResponse) => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as RpcResponse & {
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === "event") this.events.push(msg);
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      }
    });
  }

  static connect(port: number, token: string): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, {
      headers: { Authorization: `Bearer ${token}` },
    });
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

export async function enableCapability(
  port: number,
  token: string,
  params: { key: string; enabled: boolean; approval: "ask" | "allow" }
): Promise<void> {
  const operator = await TestClient.connect(port, token);
  try {
    const response = await operator.rpc("settings.setCapability", params);
    if (response.error) throw new Error(response.error.message);
  } finally {
    operator.close();
  }
}
