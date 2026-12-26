import { describe, expect, it } from "vitest";
import {
  channelIdFromOrigin,
  isCallerOrigin,
  isChannelOrigin,
  stampConnectionOrigin,
  type CallerOrigin,
} from "../index.js";

describe("CallerOrigin", () => {
  it("accepts the reserved origins and defender identities", () => {
    const accepted: CallerOrigin[] = [
      "operator",
      "agent",
      "acp",
      "cron",
      "verifier",
      "defender:1",
      "defender:watch-2",
      "channel:ops",
    ];
    for (const origin of accepted) {
      expect(isCallerOrigin(origin)).toBe(true);
    }
  });

  it("rejects unknown, empty, and malformed origins", () => {
    for (const value of [
      "",
      "primary",
      "scheduler",
      "defender:",
      "defender:bad id",
      "DEFENDER:1",
      1,
      null,
      undefined,
    ]) {
      expect(isCallerOrigin(value)).toBe(false);
    }
  });

  it("prioritizes ticket binding over default and caller-supplied origins", () => {
    expect(stampConnectionOrigin({ boundAgentId: "primary" })).toBe("agent");
    expect(stampConnectionOrigin({ boundAgentId: "primary", callerHeader: "acp" })).toBe("agent");
  });

  it("stamps acp only from a recognized ACP handshake and otherwise operator", () => {
    expect(stampConnectionOrigin({ protocol: "vanta.acp" })).toBe("acp");
    expect(
      stampConnectionOrigin({ protocol: "chat, vanta.acp" })
    ).toBe("acp");
    expect(stampConnectionOrigin({ callerHeader: "acp" })).toBe("acp");
    expect(stampConnectionOrigin({ callerHeader: "ACP" })).toBe("acp");
    expect(stampConnectionOrigin({})).toBe("operator");
    expect(stampConnectionOrigin({ callerHeader: "cron" })).toBe("operator");
    expect(stampConnectionOrigin({ callerHeader: "verifier" })).toBe("operator");
    expect(stampConnectionOrigin({ protocol: "vanta.operator" })).toBe(
      "operator"
    );
  });

  it("parses channel origins without accepting handshake spoofing", () => {
    expect(isChannelOrigin("channel:ops")).toBe(true);
    expect(channelIdFromOrigin("channel:ops")).toBe("ops");
    expect(isChannelOrigin("operator")).toBe(false);
    expect(isChannelOrigin("channel:")).toBe(false);
  });
});
