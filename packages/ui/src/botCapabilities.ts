import type { BotCapabilities, BotDiscovery } from "./types.js";

export async function discoverBots(
  request: () => Promise<Response>,
  previous?: BotCapabilities,
): Promise<BotDiscovery> {
  try {
    const response = await request();
    if (response.status === 404 || response.status === 501)
      return { state: "legacy" };
    if (response.status === 401 || response.status === 403)
      return { state: "denied" };
    if (response.ok) {
      if (response.headers.get("content-type")?.includes("text/html"))
        return { state: "legacy" };
      const data = await response.json();
      if (
        data?.apiVersion === "vanta.bots/v1" &&
        data.features &&
        typeof data.features === "object" &&
        !Array.isArray(data.features) &&
        Object.values(data.features).every(
          (value) => typeof value === "boolean",
        ) &&
        (data.methods === undefined ||
          (Array.isArray(data.methods) &&
            data.methods.every((m: unknown) => typeof m === "string")))
      ) {
        return { state: "available", capabilities: data };
      }
    }
  } catch {
    // A failed probe says nothing about the existing workspace.
  }
  return { state: "unavailable", previous };
}
