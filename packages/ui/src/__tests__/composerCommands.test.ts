import { it, expect } from "vitest";
import { slashQuery, insertCommand } from "../composerCommands.js";
it("ignores code and paths and preserves surrounding prose", () => {
  expect(slashQuery("~~~\n/re", 7)).toBeUndefined();
  expect(slashQuery("a/re", 4)).toBeUndefined();
  expect(slashQuery("a /re", 5)).toBe("re");
  expect(insertCommand("a /re b", 5, "re", "Review")).toBe("a Review b");
});
