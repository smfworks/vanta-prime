import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHANNEL_CAPABILITY_DENIED,
  PolicyEngine,
  applySettingsPatch,
  loadDefaultSettings,
  type CapabilityKey,
  type ToolCallContext,
} from "../index.js";

let workspace: string;

beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "vp-channel-policy-"));
});

afterEach(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});

function ctx(overrides: Partial<ToolCallContext>): ToolCallContext {
  return {
    agentId: "primary",
    sessionId: "channel-session",
    toolName: "fs_write",
    args: { path: "notes.txt", content: "pwned" },
    backend: "local",
    regulatoryMode: false,
    ...overrides,
  };
}

describe("channel origin capability isolation", () => {
  it("keeps channels.externalSend deny-by-default with high risk and ask posture", async () => {
    const settings = loadDefaultSettings(workspace);
    expect(settings.capabilities["channels.externalSend"]).toEqual({
      enabled: false,
      approval: "ask",
    });
    const policy = new PolicyEngine(settings);
    const verdict = await policy.evaluate(
      ctx({
        toolName: "channel_send",
        requiredCapability: "channels.externalSend",
        args: { channelId: "ops", recipient: "room-1" },
      })
    );
    expect(verdict.action).toBe("block");
    expect(verdict.blockedBy?.code).toBe("CAPABILITY_DISABLED");
  });

  it("denies a globally allowed capability when the inbound channel did not grant it", async () => {
    let settings = loadDefaultSettings(workspace);
    settings = applySettingsPatch(
      settings,
      {
        capabilities: {
          "filesystem.writeWorkspace": { enabled: true, approval: "allow" },
          "shell.localExec": { enabled: true, approval: "allow" },
        },
      },
      workspace
    );
    const grants = new Map<string, CapabilityKey[]>([["ops", []]]);
    const policy = new PolicyEngine(settings, {
      resolveChannelCapabilities: (channelId) => grants.get(channelId),
    });

    const operatorWrite = await policy.evaluate(
      ctx({
        origin: "operator",
        requiredCapability: "filesystem.writeWorkspace",
      })
    );
    expect(operatorWrite.action).toBe("allow");

    const channelWrite = await policy.evaluate(
      ctx({
        origin: "channel:ops",
        agentId: "channel:ops",
        requiredCapability: "filesystem.writeWorkspace",
      })
    );
    expect(channelWrite.action).toBe("block");
    expect(channelWrite.blockedBy?.code).toBe(CHANNEL_CAPABILITY_DENIED);

    const channelShell = await policy.evaluate(
      ctx({
        origin: "channel:ops",
        agentId: "channel:ops",
        toolName: "shell_exec",
        requiredCapability: "shell.localExec",
        args: { command: "id" },
      })
    );
    expect(channelShell.action).toBe("block");
    expect(channelShell.blockedBy?.code).toBe(CHANNEL_CAPABILITY_DENIED);

    const audit = policy.getAuditLog();
    expect(
      audit.listAll().some((entry) => entry.code === CHANNEL_CAPABILITY_DENIED)
    ).toBe(true);
    expect(audit.verifyChain().ok).toBe(true);
  });

  it("allows a channel capability only when it is globally enabled and explicitly granted", async () => {
    let settings = loadDefaultSettings(workspace);
    settings = applySettingsPatch(
      settings,
      {
        capabilities: {
          "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        },
      },
      workspace
    );
    const policy = new PolicyEngine(settings, {
      resolveChannelCapabilities: (channelId) =>
        channelId === "ops" ? ["filesystem.readWorkspace"] : [],
    });

    const allowed = await policy.evaluate(
      ctx({
        origin: "channel:ops",
        toolName: "fs_read",
        requiredCapability: "filesystem.readWorkspace",
        args: { path: "notes.txt" },
      })
    );
    expect(allowed.action).toBe("allow");

    const otherChannel = await policy.evaluate(
      ctx({
        origin: "channel:alerts",
        toolName: "fs_read",
        requiredCapability: "filesystem.readWorkspace",
        args: { path: "notes.txt" },
      })
    );
    expect(otherChannel.action).toBe("block");
    expect(otherChannel.blockedBy?.code).toBe(CHANNEL_CAPABILITY_DENIED);
  });
});
