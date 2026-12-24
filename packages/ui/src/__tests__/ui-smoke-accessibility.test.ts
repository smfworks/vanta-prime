import { afterEach, expect, it } from "vitest";
import { checkAccessibility } from "./axeHelpers.js";
import { SmokeRun, SMOKE_ENABLED, openPolishFixture } from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
for (const theme of ["dark", "light"] as const) {
  it.skipIf(!SMOKE_ENABLED)("keyboard navigation and dialogs in " + theme, async () => {
    const page = await openPolishFixture(smoke, theme);
    expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
    const skip = page.getByRole("link", { name: "Skip to workspace" });
    await skip.focus();
    await page.keyboard.press("Enter");
    expect(await page.locator("main:focus").count()).toBe(1);
    const rail = page.getByRole("navigation", { name: "Bot rail" });
    await rail.getByText("Fleet").press("Enter");
    await page.getByLabel("Search bots").waitFor();
    await checkAccessibility(page, "Fleet");
    const create = page.getByRole("button", { name: "Create bot", exact: true });
    await create.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await checkAccessibility(page, "Template picker");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await create.evaluate(node => node === document.activeElement)).toBe(true);
    await rail.locator('a[href="#/bots/review/chat"]').press("Enter");
    await page.locator("#chat-message").waitFor();
    await page.getByRole("button", { name: "Open Studio" }).press("Enter");
    await dialog.waitFor();
    await checkAccessibility(page, "Studio");
  }, 60000);
}
