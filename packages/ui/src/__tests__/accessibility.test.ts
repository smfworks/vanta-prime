import { expect, it } from "vitest";
import { announcement } from "../accessibility.js";

it("only announces known response and connection states", () => {
  expect(announcement()).toBe("");
  expect(announcement("partial message")).toBe("");
  expect(announcement("running")).toBe("Response started.");
  expect(announcement("waiting")).toBe("Waiting for approval.");
  expect(announcement("completed")).toBe("Response complete.");
  expect(announcement("cancelled")).toBe("Response stopped.");
  expect(announcement("offline")).toBe("Connection lost.");
  expect(announcement("online")).toBe("Connection restored.");
});
