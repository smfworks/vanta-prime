import { it, expect, vi } from "vitest";
import { fleet } from "../botStore.js";
import { BotClient } from "../botClient.js";
it("loads pages without per-card RPCs", async () => {
  const client = new BotClient("", "");
  const calls = vi
    .spyOn(client, "call")
    .mockResolvedValueOnce({ bots: [1], next: 1 })
    .mockResolvedValueOnce({ bots: [2], next: null });
  expect(await fleet(client)).toEqual([1, 2]);
  expect(calls.mock.calls).toEqual([
    ["fleet.summary", { offset: 0 }],
    ["fleet.summary", { offset: 1 }],
  ]);
  calls.mockResolvedValueOnce({ bots: [], next: 0 });
  await expect(fleet(client)).rejects.toThrow();
});
