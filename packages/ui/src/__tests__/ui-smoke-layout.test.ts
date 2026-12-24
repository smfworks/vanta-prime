import { afterEach, describe, expect, it } from "vitest";
import { violations } from "./smokeAccessibility.js";
import { SMOKE_ENABLED, SmokeRun, dismissWizardIfOpen, waitForConnection } from "./smokeHarness.js";

const sizes = [
  [1280, 800], [1440, 900], [1920, 1080], [1024, 768],
  [768, 1024], [390, 844], [320, 720],
] as const;

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

describe.skipIf(!SMOKE_ENABLED)("Workspace layout", () => {
  for (const theme of ["dark", "light"] as const) {
    it(`keeps chat reachable in ${theme} mode`, async () => {
      const { port } = await smoke.gateway({
        workspaceRoot: smoke.workspace(`layout-${theme}`),
        provider: { id: "layout", complete: async () => ({ content: "Ready", toolCalls: [] }) },
      });
      const page = await smoke.servedPage(port, undefined, (fresh) =>
        fresh.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
      );
      await waitForConnection(page, "online");
      await dismissWizardIfOpen(page);
      const composer = page.locator("#chat-message");
      await composer.waitFor();
      expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
      const trigger = page.getByRole("button", { name: "Inspector", exact: true });
      expect(await trigger.evaluate(node => parseFloat(getComputedStyle(node).transitionDuration)))
        .toBeLessThan(0.001);

      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        ));
        await expect.poll(
          () => page.evaluate(() => document.documentElement.scrollWidth),
          { message: String(width), timeout: 3000 }
        ).toBeLessThanOrEqual(width);
        await expect.poll(
          () => composer.evaluate(node => {
            const box = node.getBoundingClientRect();
            return box.width > 0 && box.top >= 0 && box.bottom <= innerHeight &&
              document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node;
          }),
          { message: String(width), timeout: 3000 }
        ).toBe(true);
        expect(await violations(page), String(width)).toEqual([]);

        if (width === 1280 || width === 1920) {
          const stream = page.locator("#stream");
          const before = await stream.evaluate(node => node.clientWidth);
          await trigger.click();
          const mode = width === 1280 ? "overlay" : "docked";
          await page.locator(`[data-inspector-mode="${mode}"]`).waitFor();
          const after = await stream.evaluate(node => node.clientWidth);
          expect(after).toBeGreaterThanOrEqual(680);
          if (width === 1280) {
            expect(after).toBe(before);
            expect(await violations(page)).toEqual([]);
          }
          await page.keyboard.press("Escape");
          await page.locator("#inspector").waitFor({ state: "detached" });
          expect(await trigger.evaluate(node => document.activeElement === node)).toBe(true);
        }
      }
    }, 90_000);
  }
});
