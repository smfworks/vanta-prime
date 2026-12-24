import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDefaultSettings, PolicyEngine } from "@vanta-prime/policy";
import { ScopedMemory } from "../index.js";
it("isolates transcripts, assets and hybrid retrieval before ranking", async () => {
  const root = mkdtempSync(join(tmpdir(), "memory-"));
  const policy = new PolicyEngine(loadDefaultSettings(root));
  const [a, b] = ["alpha", "beta"].map(
    (id) => new ScopedMemory(root, id, policy, () => [1, 0])
  );
  try {
    const { sessionId } = a.ownership.create();
    await a.appendTurn({
      sessionId,
      agentId: "beta",
      timestamp: new Date().toISOString(),
      role: "user",
      content: "orchard",
    });
    expect((await a.searchSessionsHybrid("orchard")).length).toBe(1);
    expect(await b.searchSessionsHybrid("orchard")).toEqual([]);
    await expect(b.readTranscript(sessionId)).rejects.toThrow();
    for (const kind of ["attachment", "artifact"] as const) {
      const { assetId } = a.ownership.attach(sessionId, kind, "document");
      expect(() => b.ownership.asset(assetId)).toThrow();
    }
  } finally {
    a.close();
    b.close();
    policy.getAuditLog().close();
    rmSync(root, { recursive: true, force: true });
  }
});
