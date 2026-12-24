import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";

const src = fileURLToPath(new URL("../", import.meta.url));
const literal = /#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})\b|\b(?:rgba?|hsla?)\s*\(/gi;

it("restricts literal colors to semantic theme definitions", () => {
  const errors: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.(css|tsx)$/.test(file) || /__tests__|\.(test|spec)\.tsx$/.test(file)) continue;
    let source = readFileSync(join(src, file), "utf8");
    if (file === "index.css") {
      source = source.replace(/^:root(?:\[data-theme="(?:light|dark)"\])?\s*\{[^{}]*\}/gm,
        block => block.replace(/^\s*--vp-[\w-]+:[^;]+;/gm, ""));
    }
    for (const match of source.matchAll(literal)) errors.push(file + " " + match[0]);
  }
  expect(errors).toEqual([]);
});
