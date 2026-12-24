import { discoverBots } from "./botCapabilities.js";
import type { BotDiscovery, BotMethod } from "./types.js";

export class BotClient {
  discovery: BotDiscovery = { state: "unavailable" };

  constructor(
    private base: string,
    private token: string,
  ) {}

  private request(path: string, body?: string) {
    return fetch(this.base.replace(/\/$/, "") + "/api/bots/v1/" + path, {
      method: body ? "POST" : "GET",
      body,
      headers: {
        Authorization: "Bearer " + this.token,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
  }

  async discover() {
    const last = this.discovery;
    const previous =
      last.state === "available"
        ? last.capabilities
        : last.state === "unavailable"
          ? last.previous
          : undefined;
    return (this.discovery = await discoverBots(
      () => this.request("capabilities"),
      previous,
    ));
  }

  async call<T = unknown>(
    method: BotMethod,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const state =
      this.discovery.state === "available"
        ? this.discovery
        : await this.discover();
    if (
      state.state !== "available" ||
      !state.capabilities.features.profiles ||
      (state.capabilities.methods &&
        !state.capabilities.methods.includes(method))
    ) {
      throw new Error("Bot method unavailable.");
    }
    const response = await this.request(
      "rpc",
      JSON.stringify({ id: 1, method, params }),
    );
    const data = await response.json();
    if (!response.ok || data.error)
      throw Object.assign(
        new Error(data.error?.message ?? "Bot request failed."),
        data.error,
      );
    return data.result as T;
  }
}
