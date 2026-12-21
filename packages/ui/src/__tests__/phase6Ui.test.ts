import { describe, expect, it } from "vitest";
import {
  CHANNEL_ISOLATION_NOTICE,
  citationStatusLabel,
  citationVerificationStatus,
  formatBytes,
  healthById,
  healthLabel,
  missedPolicyLabel,
  pendingChannelApprovals,
  providersForRole,
  roleChain,
  shortHash,
  type ProviderCatalog,
  type SchedulerRunView,
} from "../phase6Ui.js";

const CATALOG: ProviderCatalog = {
  activeId: "chat-local",
  entries: [
    {
      id: "chat-local",
      label: "Chat",
      kind: "mock",
      baseUrl: "",
      model: "mock-model",
      roles: ["chat"],
      declaredHosts: [],
      secretRef: "none",
      secretStatus: "none",
    },
    {
      id: "vision-local",
      label: "Vision",
      kind: "local-http",
      baseUrl: "http://127.0.0.1:9/v1",
      model: "vision-model",
      roles: ["vision", "media"],
      declaredHosts: ["127.0.0.1"],
      secretRef: "env:EXAMPLE_TOKEN",
      secretStatus: "missing",
    },
  ],
  fallbackChains: {
    chat: ["chat-local"],
    vision: ["vision-local"],
    media: ["vision-local"],
  },
  roles: {
    chat: { chain: ["chat-local"], providers: ["chat-local"] },
    vision: { chain: ["vision-local"], providers: ["vision-local"] },
  },
};

function run(partial: Partial<SchedulerRunView>): SchedulerRunView {
  return {
    runId: "run_1",
    jobId: "cron_1",
    scheduledFor: "2026-01-01T00:00:00.000Z",
    status: "succeeded",
    missedCount: 0,
    regulatoryMode: false,
    citationCount: 0,
    ...partial,
  };
}

describe("phase 6 operator console helpers", () => {
  it("reads ordered role chains and declared providers", () => {
    expect(roleChain(CATALOG, "vision")).toEqual(["vision-local"]);
    expect(roleChain(CATALOG, "embeddings")).toEqual([]);
    expect(providersForRole(CATALOG, "media")).toEqual(["vision-local"]);
    expect(shortHash("a".repeat(64))).toBe("aaaaaaaaaaaa…");
    expect(formatBytes(12)).toBe("12 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
  });

  it("maps provider health and citation verification", () => {
    const health = healthById([
      { id: "chat-local", ok: true, latencyMs: 4 },
      { id: "vision-local", ok: false, latencyMs: 12, error: "down" },
    ]);
    expect(healthLabel(health.get("chat-local"))).toBe("available");
    expect(healthLabel(health.get("vision-local"))).toBe("unavailable");
    expect(healthLabel(undefined)).toBe("unknown");

    expect(citationVerificationStatus(run({}))).toBe("not_required");
    expect(
      citationVerificationStatus(
        run({ regulatoryMode: true, status: "succeeded", citationCount: 2 })
      )
    ).toBe("verified");
    expect(
      citationVerificationStatus(
        run({
          regulatoryMode: true,
          status: "failed",
          error: "REGULATORY_CITATION_FAILED",
        })
      )
    ).toBe("failed_closed");
    expect(citationStatusLabel("verified")).toBe("citations verified");
    expect(missedPolicyLabel("catch_up")).toBe("catch_up");
    expect(missedPolicyLabel("later")).toBe("unknown");
  });

  it("keeps channel isolation copy and pending send approvals", () => {
    expect(CHANNEL_ISOLATION_NOTICE).toContain("origin: channel:<id>");
    expect(CHANNEL_ISOLATION_NOTICE).toContain("intersection");
    const pending = pendingChannelApprovals([
      {
        id: "ap_1",
        toolName: "channels.send",
        summary: "Approve external channel send",
        source: "channels.send",
      },
      {
        id: "ap_2",
        toolName: "fs_write",
        summary: "Write a file",
        status: "pending",
      },
      {
        id: "ap_3",
        toolName: "channels.send",
        summary: "Already resolved",
        status: "approved",
      },
    ]);
    expect(pending.map((item) => item.id)).toEqual(["ap_1"]);
  });
});
