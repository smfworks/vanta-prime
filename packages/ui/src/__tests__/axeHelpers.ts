import { expect } from "vitest";
import type { Page } from "playwright-core";
import { violations } from "./smokeAccessibility.js";

export async function checkAccessibility(page: Page, surface: string) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(await violations(page), surface).toEqual([]);
}
