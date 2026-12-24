import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { AgentProfileStore } from "../store.js";
import { exportBundle, serializeBundle } from "../botBundle.js";
import { parseBundle } from "../botBundleValidation.js";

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

it("round trips the same strict manifest without machine state", () => {
  store.bots.create(request);
  store.bindings.save("review", "history", "run", { content: "private history" });
  store.bindings.bind("review", "workflow", "echo.vanta.yaml", {
    defaultInputs: { message: "Summary", directory: store.workspaceRoot, connection: {} },
  });
  const b = exportBundle(store, "review");
  expect(b.workflows[0].defaultInputs).toEqual({ message: "Summary" });
  for (const yaml of [true, false]) {
    const text = serializeBundle(b, yaml);
    expect(text).not.toContain(store.workspaceRoot);
    expect(text).not.toContain("private history");
    expect(parseBundle(text)).toEqual(b);
  }
  for (const value of [
    { hooks: [] },
    { workflows: [{ workflowId: "../other", enabled: true, defaultInputs: {} }] },
    { metadata: { ...b.metadata, avatar: { kind: "image", assetId: "unknown" } } },
    { persona: { ...b.persona, systemPrompt: store.workspaceRoot } },
  ])
    expect(() => parseBundle(JSON.stringify({ ...b, ...value }))).toThrow();
  for (const text of ["a: &a [*a]", "a: !custom value", "x".repeat(180001)])
    expect(() => parseBundle(text)).toThrow();
});
