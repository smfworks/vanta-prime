import { it, expect } from "vitest";
import { branchPrefix } from "../sessionBranches.js";
it("forks before the edited message without mutating its parent", () => {
  const turns = ["user", "assistant", "user"].map((role) => ({ role }));
  expect(branchPrefix(turns, 2)).toEqual(turns.slice(0, 2));
  expect(() => branchPrefix(turns, 1)).toThrow();
  expect(turns).toHaveLength(3);
});
