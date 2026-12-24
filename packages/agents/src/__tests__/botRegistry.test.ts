import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { AgentProfileStore } from "../store.js";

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

it("deduplicates across connections and rejects stale edits", () => {
  const other = new AgentProfileStore({ workspaceRoot: store.workspaceRoot });
  try {
    const profile = store.bots.create(request);
    expect(other.bots.create(request)).toEqual(profile);
    expect(() =>
      other.bots.create({ ...request, profile: { id: "another" } }),
    ).toThrow(/already/);
    const edit = {
      botId: "review",
      expectedRevision: 1,
      patch: { name: "Editor", identity: { tags: ["docs", "docs"] } },
    };
    expect(store.bots.update(edit).metadata.identity.tags).toEqual(["docs"]);
    expect(() => other.bots.update(edit)).toThrow(
      expect.objectContaining({
        code: "BOT_REVISION_CONFLICT",
        currentRevision: 2,
      }),
    );
    other.disable("review");
    expect(store.bots.get("review").metadata).toMatchObject({
      revision: 3,
      status: "paused",
    });
  } finally {
    other.close();
  }
});

it("rolls back collisions and rejects immutable fields", () => {
  store.bots.create(request);
  expect(() =>
    store.bots.create({
      ...request,
      operationId: "second",
      profile: { id: "other", identity: { slug: "review" } },
    }),
  ).toThrow();
  expect(store.get("other")).toBeUndefined();
  for (const patch of [
    { id: "other" },
    { enabled: false },
    { identity: { accentColor: "red" } },
  ]) {
    expect(() =>
      store.bots.update({ botId: "review", expectedRevision: 1, patch }),
    ).toThrow();
  }
});

it("protects internal profiles across both interfaces", () => {
  for (const id of ["primary", "cron"]) {
    store.ensureSystemProfile(id, store.workspaceRoot);
    expect(() => store.delete(id)).toThrow();
    expect(() => store.disable(id)).toThrow();
    expect(() =>
      store.bots.transition("archive", { botId: id, expectedRevision: 1 }),
    ).toThrow();
  }
  expect(store.bots.list().map((p) => p.agent.id)).toEqual(["primary"]);
  expect(() => store.update("cron", { name: "Scheduler" })).toThrow();
  expect(
    store.bots.update({
      botId: "primary",
      expectedRevision: 1,
      patch: { name: "Assistant" },
    }).agent.name,
  ).toBe("Assistant");
});
