import { it, expect } from "vitest";
import { contextLabel } from "../contextMeter.js";
it("never calls estimated usage measured", () => {
  expect(contextLabel(10, "draft", { promptTokens: 2, estimated: true })).not.toContain("measured");
  expect(contextLabel(10, "draft", { promptTokens: 7 })).toContain("7 measured");
});
