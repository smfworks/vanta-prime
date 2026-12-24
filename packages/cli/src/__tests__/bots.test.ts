import { expect, it } from "vitest";
import { parseArgs } from "../args.js";
import { botParams } from "../bots.js";
import { readBotBundle } from "../botDirectory.js";
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function params(...args: string[]) {
  const { command, rest, flags } = parseArgs(["bots", ...args]);
  expect(command).toEqual(["bots", args[0]]);
  return botParams(command[1], flags, rest);
}

it("builds profile requests with stable operation IDs and revision checks", () => {
  expect(params("list")).toEqual({ includeArchived: true });
  expect(params("get", "editor")).toEqual({ botId: "editor" });
  expect(
    params("create", "editor", "--operation-id", "create-editor", "--template", "writing-coach")
  ).toMatchObject({
    operationId: "create-editor",
    templateId: "writing-coach",
    profile: { id: "editor" },
  });
  expect(params("update", "editor", "--revision", "1", "--name", "Coach")).toMatchObject({
    expectedRevision: 1,
    patch: { name: "Coach" },
  });
  for (const action of ["pause", "resume", "archive", "restore"]) {
    expect(() => params(action, "editor")).toThrow(/revision/);
    expect(params(action, "editor", "--revision", "2")).toEqual({
      botId: "editor",
      expectedRevision: 2,
    });
  }
});

it("loads only managed directory entries and rejects indirect files", () => {
  const root = mkdtempSync(join(tmpdir(), "bundle-"));
  try {
    writeFileSync(join(root, "bot.json"), JSON.stringify({ persona: { file: "SOUL.md" } }));
    symlinkSync("bot.json", join(root, "SOUL.md"));
    expect(() => readBotBundle(root)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
