import { expect, it } from "vitest";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfileStore, assertAgentWorkspacePath } from "../index.js";
it("persists bindings atomically with profile membership and rejects indirect paths", () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "bindings-"));
  let store = new AgentProfileStore({ workspaceRoot });
  try {
    for (const id of ["alpha", "beta"])
      store.bots.create({
        operationId: id,
        profile: { id },
        templateId: "writing-coach",
      });
    store.bindings.bind("alpha", "skill", "outline", {});
    expect(store.require("alpha").skills).toContain("outline");
    store.bindings.bind("alpha", "skill", "outline", { enabled: false });
    store.bindings.bind("alpha", "workflow", "outline.vanta.yaml", {});
    store.close();
    store = new AgentProfileStore({ workspaceRoot });
    expect(store.require("alpha").skills).not.toContain("outline");
    expect(store.bindings.skills("alpha")).toContainEqual(
      expect.objectContaining({ skillId: "outline", enabled: false })
    );
    expect(store.bindings.list("beta", "workflow")).toEqual([]);
    const a = store.require("alpha");
    symlinkSync(store.require("beta").workspaceRoot, join(a.workspaceRoot, "link"));
    expect(() => assertAgentWorkspacePath(a, "link/new")).toThrow();
  } finally {
    store.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
