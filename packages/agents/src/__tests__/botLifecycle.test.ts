import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { AgentProfileStore } from "../store.js";
import { impact, retire } from "../botLifecycle.js";

let store: AgentProfileStore;
const request = {
  operationId: "create-review",
  templateId: "code-reviewer",
  profile: { id: "review" },
};
beforeEach(() => {
  store = new AgentProfileStore({
    workspaceRoot: mkdtempSync(join(tmpdir(), "bot-registry-")),
  });
});
afterEach(() => {
  store.close();
  rmSync(store.workspaceRoot, { recursive: true, force: true });
});

it("requires archive, current revision and exact ID before retirement", () => {
  store.bots.create(request);
  const botId = "review";
  expect(() => retire(store, botId, botId, 1)).toThrow();
  store.bots.transition("archive", { botId, expectedRevision: 1 });
  expect(() => retire(store, botId, "wrong", 2)).toThrow();
  expect(store.bots.transition("restore", { botId, expectedRevision: 2 }).metadata.status).toBe(
    "paused"
  );
  store.bots.transition("archive", { botId, expectedRevision: 3 });
  expect(impact(store, botId).revision).toBe(4);
  expect(retire(store, botId, botId, 4).deleted).toBe(true);
  expect(store.get(botId)).toBeUndefined();
  store.close();
  store = new AgentProfileStore({ workspaceRoot: store.workspaceRoot });
  expect(retire(store, botId, botId, 4).deleted).toBe(true);
  expect(() => store.bots.create({ ...request, operationId: "reused" })).toThrow();
});
