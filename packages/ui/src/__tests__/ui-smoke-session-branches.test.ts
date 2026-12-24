import { afterEach, expect, it } from "vitest";
import { SmokeRun, SMOKE_ENABLED } from "./smokeHarness.js";
import { openChat } from "./richChatHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
it.skipIf(!SMOKE_ENABLED)(
  "edits a branch and searches and exports the original",
  async () => {
    const { page, send, input, sessionId } = await openChat(smoke, async () => ({
      content: "Saved answer",
      toolCalls: [],
    }));
    await send("Original question");
    await page.getByText("Saved answer", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Edit in branch" }).click();
    await page.getByText("Branches", { exact: true }).waitFor();
    expect(await input.inputValue()).toBe("Original question");
    await send("Changed question");
    await page.getByText("Saved answer", { exact: true }).waitFor();
    await page
      .locator('a[href$="/' + sessionId + '"]')
      .filter({ hasText: "Original" })
      .click();
    await page.getByText("Original question", { exact: true }).waitFor();
    await page.getByLabel("Search conversations").fill("Saved answer");
    await page
      .getByRole("button", { name: /Saved answer/ })
      .first()
      .click();
    await page.getByText("Manage thread", { exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export JSON" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("conversation.json");
  },
  45000
);
