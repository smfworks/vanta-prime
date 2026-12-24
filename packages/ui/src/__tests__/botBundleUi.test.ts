import { expect, it } from "vitest";
import { bundleName } from "../botBundleUi.js";
it("uses portable file extensions", () => {
  expect(bundleName("review")).toBe("review.vanta-bot.json");
  expect(bundleName("review", true)).toBe("review.vanta-bot.yaml");
});
