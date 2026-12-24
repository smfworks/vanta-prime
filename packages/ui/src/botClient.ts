import { discoverBots } from "./botCapabilities.js";
import type { BotDiscovery, BotMethod } from "./types.js";

export class BotClient {
  discovery: BotDiscovery = { state: "unavailable" };

  constructor(
    private base: string,
    private token: string,
    private transport: (url: string, init: RequestInit) => Promise<Response> = (url, init) =>
      fetch(url, init)
  ) {}

  private request(path: string, body?: string, timeout = 10000) {
    return this.transport(this.base.replace(/\/$/, "") + "/api/bots/v1/" + path, {
      method: body ? "POST" : "GET",
      body,
      headers: {
        Authorization: "Bearer " + this.token,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(timeout),
      redirect: "error",
    });
  }

  async subscribe(ids: string[], signal: AbortSignal, changed: () => void) {
    const query = new URLSearchParams(ids.map((id) => ["botId", id]));
    const response = await this.transport(
      this.base.replace(/\/$/, "") + "/api/bots/v1/events?" + query,
      { signal, redirect: "error", headers: { Authorization: "Bearer " + this.token } }
    );
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.includes("text/event-stream")
    )
      throw Error("Stream unavailable");
    const reader = response.body.getReader();
    while (!(await reader.read()).done) changed();
  }
  async discover(execution = false) {
    const last = this.discovery;
    const previous =
      last.state === "available"
        ? last.capabilities
        : last.state === "unavailable"
          ? last.previous
          : undefined;
    return (this.discovery = await discoverBots(
      () => this.request(execution ? "capabilities?execution=1" : "capabilities"),
      previous
    ));
  }

  async call<T = unknown>(method: BotMethod, params: Record<string, unknown> = {}): Promise<T> {
    const state =
      this.discovery.state === "available" &&
      (method.startsWith("bots.") || this.discovery.capabilities.methods?.includes(method))
        ? this.discovery
        : await this.discover(!method.startsWith("bots."));
    if (
      state.state !== "available" ||
      !state.capabilities.features.profiles ||
      (!method.startsWith("bots.") && !state.capabilities.features.execution) ||
      (state.capabilities.methods && !state.capabilities.methods.includes(method))
    ) {
      throw new Error("Bot method unavailable.");
    }
    const executing = method === "botWorkflows.run" || method === "automations.trigger";
    const response = await this.request(
      "rpc",
      JSON.stringify({ id: 1, method, params }),
      executing ? 120000 : 10000
    );
    const data = await response.json();
    if (!response.ok || data.error)
      throw Object.assign(new Error(data.error?.message ?? "Bot request failed."), data.error);
    return data.result as T;
  }
}
