import { it, expect, vi } from "vitest";
import { fleet } from "../botStore.js";
import { BotClient } from "../botClient.js";
it("loads pages without per-card RPCs", async () => {
  const client = new BotClient("", "");
  const row = (botId: string) => ({
    botId, name: botId, identity: { avatar: {}, tags: [] }, active: [], capabilities: {},
  });
  const calls = vi
    .spyOn(client, "call")
    .mockResolvedValueOnce({ bots: [row("review")], next: 1 })
    .mockResolvedValueOnce({ bots: [row("support")], next: null });
  expect(await fleet(client)).toEqual([row("review"), row("support")]);
  expect(calls.mock.calls).toEqual([
    ["fleet.summary", { offset: 0 }],
    ["fleet.summary", { offset: 1 }],
  ]);
  calls.mockResolvedValueOnce({ bots: [], next: 0 });
  await expect(fleet(client)).rejects.toThrow();
});

it("rejects missing data and malformed pagination before updating the rail", async () => {
  const client = new BotClient("", "");
  const calls = vi.spyOn(client, "call");
  for (const page of [
    null, {}, { bots: [null], next: null }, { bots: [{ name: "Support" }], next: null },
    { bots: [], next: 1 }, { bots: [], next: "1" },
  ]) {
    calls.mockResolvedValueOnce(page);
    await expect(fleet(client)).rejects.toThrow(/Invalid/);
  }
});
