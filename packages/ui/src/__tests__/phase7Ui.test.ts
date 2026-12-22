import { describe, expect, it } from "vitest";
import {
  agentStatusLabel,
  enabledCapabilityGrants,
  formatUsd,
  keyStatusLabel,
  shortDigest,
  spanTone,
  verificationLabel,
} from "../phase7Ui.js";

describe("phase 7 operator console helpers", () => {
  it("lists enabled capability grants and agent status", () => {
    expect(
      enabledCapabilityGrants({
        "filesystem.readWorkspace": { enabled: true, approval: "allow" },
        "shell.localExec": { enabled: false, approval: "ask" },
      })
    ).toEqual(["filesystem.readWorkspace:allow"]);
    expect(agentStatusLabel(true)).toBe("enabled");
    expect(agentStatusLabel(false)).toBe("disabled");
  });

  it("maps span, key, and verification labels", () => {
    expect(spanTone("ok")).toBe("verified");
    expect(spanTone("denied")).toBe("warn");
    expect(spanTone("error")).toBe("block");
    expect(keyStatusLabel(false)).toBe("active");
    expect(keyStatusLabel(true)).toBe("revoked");
    expect(verificationLabel(null)).toBe("not verified");
    expect(
      verificationLabel({
        ok: true,
        code: "INDEX_VERIFY_OK",
        verifiedAt: "2026-12-22T00:00:00.000Z",
      })
    ).toContain("verified");
    expect(formatUsd(0.00125)).toBe("$0.001250");
    expect(shortDigest("a".repeat(64))).toBe("aaaaaaaaaaaa…");
  });
});
