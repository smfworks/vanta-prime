import { FROZEN_RPC_METHODS_V1, RPC_API_VERSION } from "../api.js";
import { expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfileStore } from "@vanta-prime/agents";
import { MemoryStore } from "@vanta-prime/memory";
import { PolicyEngine, loadDefaultSettings } from "@vanta-prime/policy";
import { botHandlers } from "../botHandlers.js";

it("preserves a legacy primary session and v1 profile reads across two opens", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "upgrade-"));
  const memory = () => new MemoryStore(workspaceRoot, new PolicyEngine(loadDefaultSettings(workspaceRoot)));
  try {
    const legacy = new AgentProfileStore({ workspaceRoot });
    legacy.ensureSystemProfile("primary", workspaceRoot);
    const original = legacy.require("primary");
    legacy.close();
    const db = new Database(legacy.dbPath);
    db.exec("DROP TABLE bot_operations; DROP TABLE bot_metadata; DROP TABLE bot_migrations;");
    db.close();
    const history = memory();
    const turn = { sessionId: "legacy", agentId: "primary", role: "user" as const,
      content: "Review the draft", timestamp: "2026-01-01T00:00:00.000Z" };
    await history.appendTurn(turn);
    history.close();
    for (let open = 0; open < 2; open++) {
      const store = new AgentProfileStore({ workspaceRoot });
      const sessions = memory();
      try {
        expect(RPC_API_VERSION).toBe("1.0");
        expect(FROZEN_RPC_METHODS_V1).toEqual(expect.arrayContaining(["sessions.get", "sessions.list"]));
        expect(sessions.listSessions(50)).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: turn.sessionId })]));
        const rpc = botHandlers(store.bots);
        const profile = rpc["bots.get"]({ botId: "primary" });
        expect(profile).toMatchObject({ agent: original, metadata: { revision: 1 } });
        expect(rpc["bots.list"]({}).bots).toEqual([profile]);
        expect((await sessions.getTranscript(turn.sessionId)).entries).toMatchObject([turn]);
      } finally {
        sessions.close();
        store.close();
      }
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
