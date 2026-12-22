import { describe, expect, it } from "vitest";
import { sanitizeRpcParams } from "../api.js";

describe("sanitizeRpcParams", () => {
  it("strips prototype keys deeply across nested objects and arrays", () => {
    const nested = JSON.parse(
      '{"ok":true,"child":{"constructor":{"polluted":true},"keep":1},"list":[{"prototype":{"x":1},"name":"a"}]}'
    ) as Record<string, unknown>;
    const sanitized = sanitizeRpcParams(nested);
    expect(sanitized.ok).toBe(true);
    expect((sanitized.child as Record<string, unknown>).keep).toBe(1);
    expect((sanitized.child as Record<string, unknown>).constructor).toBeUndefined();
    expect(((sanitized.list as Array<Record<string, unknown>>)[0] ?? {}).prototype).toBeUndefined();
    expect(((sanitized.list as Array<Record<string, unknown>>)[0] ?? {}).name).toBe("a");
  });
});
