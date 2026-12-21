import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SlotQueue,
  SubagentRunStore,
  assertSubagentDepth,
  checkSubagentBudget,
  emptySubagentUsage,
  intersectSubagentCapabilities,
  intersectSubagentTools,
  newSubagentId,
  resolveConcurrencySlots,
  resolveSubagentBudget,
  toolsRequireDocker,
  type SubagentRunRecord,
} from "../index.js";

function sampleRecord(overrides: Partial<SubagentRunRecord> = {}): SubagentRunRecord {
  const now = "2026-12-21T12:00:00.000Z";
  return {
    version: 1,
    id: "sa_abcdef123456",
    name: "reader",
    role: "reader",
    parentSessionId: "sess-1",
    prompt: "inspect notes",
    allowedCapabilities: ["filesystem.readWorkspace"],
    allowedTools: ["fs_read"],
    isolation: "in-process-restricted",
    budget: resolveSubagentBudget(),
    state: "running",
    usage: emptySubagentUsage(),
    createdAt: now,
    startedAt: now,
    origin: "subagent",
    depth: 1,
    ...overrides,
  };
}

describe("subagent capability subset", () => {
  it("narrows to the parent and strips capabilities the parent lacks", () => {
    const result = intersectSubagentCapabilities(
      ["filesystem.readWorkspace", "filesystem.writeWorkspace"],
      [
        "filesystem.readWorkspace",
        "shell.localExec",
        "subagents.spawn",
        "persistent.start",
      ]
    );
    expect(result.allowed).toEqual(["filesystem.readWorkspace"]);
    expect(result.stripped).toEqual([
      "shell.localExec",
      "subagents.spawn",
      "persistent.start",
    ]);
  });

  it("never grants nested spawn or control-plane capabilities", () => {
    const result = intersectSubagentCapabilities(
      ["subagents.spawn", "filesystem.readWorkspace", "skills.selfModify"],
      ["subagents.spawn", "skills.selfModify", "filesystem.readWorkspace"]
    );
    expect(result.allowed).toEqual(["filesystem.readWorkspace"]);
    expect(result.stripped).toContain("subagents.spawn");
    expect(result.stripped).toContain("skills.selfModify");
  });

  it("intersects tools with the parent allowlist and isolation mode", () => {
    const result = intersectSubagentTools({
      parentTools: ["fs_read", "fs_write", "shell_exec", "subagent_spawn"],
      requested: ["fs_read", "fs_write", "shell_exec", "subagent_spawn", "persistent_finish"],
      allowedCapabilities: ["filesystem.readWorkspace", "filesystem.writeWorkspace"],
      isolation: "in-process-restricted",
    });
    expect(result.allowed).toEqual(["fs_read"]);
    expect(result.stripped).toEqual(
      expect.arrayContaining(["fs_write", "shell_exec", "subagent_spawn", "persistent_finish"])
    );
  });

  it("requires docker isolation when shell or mutating tools remain", () => {
    expect(toolsRequireDocker(["fs_read"])).toBe(false);
    expect(toolsRequireDocker(["fs_read", "shell_exec"])).toBe(true);
  });
});

describe("subagent depth and budget", () => {
  it("enforces a hard depth cap of 1", () => {
    expect(() => assertSubagentDepth("subagent", 0)).toThrow(/SUBAGENT_DEPTH/);
    expect(() => assertSubagentDepth("operator", 1)).toThrow(/SUBAGENT_DEPTH/);
    expect(() => assertSubagentDepth("operator_console", 0)).not.toThrow();
  });

  it("detects each budget ceiling", () => {
    const budget = resolveSubagentBudget({
      maxRounds: 2,
      maxWallClockMs: 100,
      maxTotalTokens: 10,
      maxToolCalls: 3,
    });
    expect(checkSubagentBudget(budget, { ...emptySubagentUsage(), rounds: 2 })).toBe(
      "max_rounds"
    );
    expect(
      checkSubagentBudget(budget, { ...emptySubagentUsage(), activeMs: 100 })
    ).toBe("max_wall_clock");
    expect(checkSubagentBudget(budget, { ...emptySubagentUsage(), tokens: 10 })).toBe(
      "max_tokens"
    );
    expect(
      checkSubagentBudget(budget, { ...emptySubagentUsage(), toolCalls: 3 })
    ).toBe("max_tool_calls");
    expect(checkSubagentBudget(budget, emptySubagentUsage())).toBeNull();
  });

  it("honors local and frontier concurrency slots", async () => {
    const local = new SlotQueue({ slots: resolveConcurrencySlots("local") });
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    await Promise.all([
      local.run(async () => {
        await delay(30);
        return 1;
      }),
      local.run(async () => {
        await delay(30);
        return 2;
      }),
    ]);
    expect(local.maxConcurrent).toBe(1);
    expect(resolveConcurrencySlots("frontier")).toBe(3);
  });
});

describe("subagent store", () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-subagent-store-"));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it("writes records atomically and recovers running rows as killed on boot", () => {
    const store = new SubagentRunStore(workspace);
    const running = sampleRecord({ id: newSubagentId(), state: "running" });
    const queued = sampleRecord({
      id: newSubagentId(),
      state: "queued",
      startedAt: undefined,
    });
    store.save(running);
    store.save(queued);
    expect(store.load(running.id)?.state).toBe("running");
    expect(fs.existsSync(path.join(workspace, "subagents", `${running.id}.json`))).toBe(
      true
    );

    const recovered: SubagentRunRecord[] = [];
    for (const record of store.listActive()) {
      const killed: SubagentRunRecord = {
        ...record,
        state: "killed",
        killReason: "gateway_restarted",
        endedAt: "2026-12-21T12:01:00.000Z",
      };
      store.save(killed);
      recovered.push(killed);
    }
    expect(recovered).toHaveLength(2);
    expect(store.load(running.id)?.state).toBe("killed");
    expect(store.load(running.id)?.killReason).toBe("gateway_restarted");
    expect(store.listActive()).toHaveLength(0);
  });
});
