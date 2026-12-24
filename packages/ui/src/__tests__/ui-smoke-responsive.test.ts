import { afterEach, expect, it } from "vitest";
import { checkAccessibility } from "./axeHelpers.js";
import { SmokeRun, SMOKE_ENABLED, openPolishFixture } from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
it.skipIf(!SMOKE_ENABLED)("bot chat reflows through desktop, tablet and narrow layouts", async () => {
  const page = await openPolishFixture(smoke, "light");
  await page.locator('nav[aria-label="Bot rail"] a[href="#/bots/review/chat"]').click();
  const input = page.locator("#chat-message");
  await page.getByRole("button", { name: "Open Studio" }).waitFor();
  await input.waitFor();
  // 640 by 400 is the CSS viewport of a 1280 by 800 window at 200% zoom.
  for (const [width, height] of [[1920, 1080], [1280, 800], [768, 1024], [640, 400], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    if (width === 1280) {
      await expect.poll(() => input.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight &&
          document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node;
      })).toBe(true);
    }
  }
  await checkAccessibility(page, "Mobile bot chat");
}, 60000);
