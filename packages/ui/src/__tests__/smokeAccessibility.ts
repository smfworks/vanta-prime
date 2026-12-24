import fs from "node:fs";
import { createRequire } from "node:module";
import type { AxeResults } from "axe-core";
import type { Page } from "playwright-core";

const AXE = fs.readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** Serious and critical problems, each with the element that causes it. */
export async function violations(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => "axe" in window))) await page.evaluate(AXE);
  const results = await page.evaluate(async () => {
    // Plugin panels are third-party pages in their own sandbox.
    const { axe } = window as unknown as {
      axe: { run: (context: object, options: object) => Promise<AxeResults> };
    };
    return axe.run({ exclude: ["iframe"] }, { resultTypes: ["violations"], iframes: false });
  });
  return results.violations
    .filter((item) => item.impact === "serious" || item.impact === "critical")
    .flatMap((item) =>
      item.nodes.map((node) => `${item.id}: ${node.target.join(" ")} ${node.html.slice(0, 160)}`)
    );
}

