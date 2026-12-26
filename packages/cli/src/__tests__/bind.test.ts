import { expect, it } from "vitest";
import { parseArgs } from "../args.js";

it.each([["--host=0.0.0.0"], ["--host", "::"]])("rejects unsafe bind flags %s", (...args) => {
  expect(() => parseArgs([...args, "start"])).toThrow(/loopback/);
});

it("pins localhost to a loopback literal", () => {
  expect(parseArgs(["--host", "localhost", "start"]).flags.host).toBe("127.0.0.1");
});
