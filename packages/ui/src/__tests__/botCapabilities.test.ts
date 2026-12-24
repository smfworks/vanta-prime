import { BotClient } from "../botClient.js";
import { expect, it, vi } from "vitest";
import { discoverBots } from "../botCapabilities.js";

it("distinguishes legacy, partial support, access denial and outage", async () => {
  const previous = {
    apiVersion: "vanta.bots/v1" as const,
    features: { profiles: true, eventReplay: false },
  };
  expect(await discoverBots(async () => Response.json(previous))).toEqual({
    state: "available",
    capabilities: previous,
  });
  for (const [status, state] of [
    [404, "legacy"],
    [403, "denied"],
    [503, "unavailable"],
  ] as const) {
    expect(
      (await discoverBots(async () => new Response(null, { status }))).state,
    ).toBe(state);
  }
  expect(
    await discoverBots(async () => {
      throw new Error("offline");
    }, previous),
  ).toEqual({ state: "unavailable", previous });
});

it("negotiates only advertised methods and retains capabilities across failed retries", async () => {
  const capabilities = {
    apiVersion: "vanta.bots/v1",
    features: { profiles: true },
    methods: ["bots.list"],
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(capabilities))
    .mockResolvedValueOnce(Response.json({ result: { bots: [] } }))
    .mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", request);
  try {
    const client = new BotClient("", crypto.randomUUID());
    await expect(client.call("bots.list")).resolves.toEqual({ bots: [] });
    expect(request.mock.calls[0][0]).toBe("/api/bots/v1/capabilities");
    expect(request.mock.calls[1][0]).toBe("/api/bots/v1/rpc");
    await expect(client.call("bots.create")).rejects.toThrow(/unavailable/);
    expect(await client.discover()).toEqual({
      state: "unavailable",
      previous: capabilities,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
