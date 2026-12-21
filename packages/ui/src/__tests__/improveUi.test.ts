import { describe, expect, it } from "vitest";
import { shortHash, statusTone } from "../improveUi.js";

describe("improve UI helpers", () => {
  it("maps promotion and candidate statuses to badge tones", () => {
    expect(statusTone("promoted")).toBe("verified");
    expect(statusTone("shadow")).toBe("warn");
    expect(statusTone("rolled_back")).toBe("block");
    expect(statusTone("no_change")).toBe("muted");
  });

  it("shortens evidence hashes for operator lists", () => {
    expect(shortHash("a".repeat(64))).toBe(`${"a".repeat(12)}…`);
    expect(shortHash(undefined)).toBe("—");
  });
});
