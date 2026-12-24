import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { AgentProfileStore } from "@vanta-prime/agents";
import { exportBundle, serializeBundle, parseBundle } from "@vanta-prime/agents";
import { uploadAvatar } from "../botAssets.js";
import { retirement } from "../botOperations.js";
import { BotRuns } from "../botRuns.js";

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

it("validates raster uploads and blocks stale deletion", () => {
  store.bots.create(request);
  expect(() => uploadAvatar(store, "review", "invalid", 1)).toThrow();
  const profile = uploadAvatar(store, "review", Buffer.alloc(16384).toString("base64"), 1);
  expect(profile.metadata.identity.avatar.kind).toBe("image");
  const manifest = exportBundle(store, "review");
  expect(parseBundle(serializeBundle(manifest, true)).avatarPixels).toBe(
    Buffer.alloc(16384).toString("base64")
  );
  expect(() =>
    retirement(
      store,
      new BotRuns(),
      "review",
      { confirmation: "review", expectedRevision: 1 },
      true
    )
  ).toThrow();
});
