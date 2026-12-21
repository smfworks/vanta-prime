import { createRequire } from "node:module";
import path from "node:path";
import { repoRoot } from "./paths.mjs";

const require = createRequire(path.join(repoRoot, "packages/gateway/package.json"));
const WebSocket = require("ws");

export class DemoClient {
  #nextId = 1;
  #pending = new Map();
  events = [];

  constructor(ws) {
    this.ws = ws;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (typeof msg.id === "number" && this.#pending.has(msg.id)) {
        const resolve = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        resolve(msg);
      } else if (typeof msg.method === "string") {
        this.events.push(msg);
      }
    });
  }

  static connect(port, token) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`);
    return new Promise((resolve, reject) => {
      ws.once("open", () => resolve(new DemoClient(ws)));
      ws.once("error", reject);
    });
  }

  rpc(method, params) {
    const id = this.#nextId++;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  async result(method, params) {
    const response = await this.rpc(method, params);
    if (response.error) {
      const err = new Error(response.error.message);
      err.code = response.error.code;
      throw err;
    }
    return response.result;
  }

  close() {
    this.ws.close();
  }
}

export async function waitForEvent(client, event, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = client.events.find(
      (item) => item.method === "event" && item.params?.event === event
    );
    if (found) return found.params ?? {};
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for event ${event}`);
}
