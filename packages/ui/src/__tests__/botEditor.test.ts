import { expect, it } from "vitest";
import { start, diff } from "../botEditor.js";
it("only submits edited fields", () => {
  const draft = start();
  expect(diff(draft, { ...draft, name: "New" })).toEqual({ name: "New" });
  expect(draft.name).toBe("");
});
