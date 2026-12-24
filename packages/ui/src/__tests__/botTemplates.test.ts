import { expect, it } from "vitest";
import { start } from "../botEditor.js";
import { templates } from "../botTemplates.js";
it("provides four distinct starters and a minimal blank profile", () => {
  expect(templates.length).toBe(5);
  expect(new Set(templates.map((_, i) => start(i).identity.slug)).size).toBe(5);
  expect(start().capabilities).toEqual({});
});
