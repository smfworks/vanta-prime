import { it, expect } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fsReadHandler, fsWriteHandler, type WorkflowHandlerContext } from "../index.js";
it("confines reads and writes including new files through links", () => {
  const root = mkdtempSync(join(tmpdir(), "workflow-"));
  const executionRoot = join(root, "alpha");
  mkdirSync(executionRoot);
  symlinkSync(root, join(executionRoot, "link"));
  const ctx = (path: string) =>
    ({
      executionRoot,
      workspaceRoot: root,
      inputs: { path, content: "text" },
      blockedPathPatterns: [],
    }) as unknown as WorkflowHandlerContext;
  try {
    fsWriteHandler(ctx("file"));
    expect(fsReadHandler(ctx("file"))).toMatchObject({ output: { content: "text" } });
    for (const target of ["../file", "link/file"])
      for (const handler of [fsReadHandler, fsWriteHandler])
        expect(() => handler(ctx(target))).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
