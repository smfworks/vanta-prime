import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it } from "vitest";
import { AgentProfileStore } from "@vanta-prime/agents";
import { exportBundle, serializeBundle } from "@vanta-prime/agents";
import { PolicyEngine, loadDefaultSettings } from "@vanta-prime/policy";
import { importBot } from "../botImport.js";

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

it("previews without writes, applies once, isolates storage and disables jobs", () => {
  store.ensureSystemProfile("primary", store.workspaceRoot);
  store.bots.create(request);
  const policy = new PolicyEngine(loadDefaultSettings(store.workspaceRoot));
  const b = exportBundle(store, "review");
  b.automations.push({
    name: "Digest",
    trigger: { kind: "interval", everySeconds: 300 },
    action: { kind: "prompt", prompt: "Summarize" },
  });
  const bundle = serializeBundle(b);
  const run = (method: string, input = bundle) =>
    importBot(store, policy, [], [], method, { bundle: input, operationId: "import" });
  expect(run("studio.preview")).toMatchObject({ valid: true, unresolved: [] });
  expect(() => run("studio.apply", "{}")).toThrow();
  expect(store.bots.list()).toHaveLength(2);
  const first = run("studio.apply");
  expect(run("studio.apply")).toEqual(first);
  if (!("agent" in first)) throw Error();
  expect(first.metadata.status).toBe("paused");
  store.bindings.save("review", "history", "run", { status: "completed" });
  const clone = importBot(store, policy, [], [], "studio.clone", {
    botId: "review",
    operationId: "clone",
  });
  if (!("agent" in clone)) throw Error();
  expect(clone.agent.workspaceRoot).not.toBe(store.require("review").workspaceRoot);
  expect(store.bindings.list(clone.agent.id, "history")).toEqual([]);
  expect(clone.metadata.identity.slug).not.toBe("review");
  expect(store.bindings.namespace(first.agent.id)).not.toBe(store.bindings.namespace("review"));
  expect(store.bindings.list(first.agent.id, "job")).toMatchObject([{ enabled: false }]);
});
