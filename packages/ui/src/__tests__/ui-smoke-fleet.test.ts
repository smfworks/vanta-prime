import { afterEach, it, expect } from "vitest";
import { violations } from "./smokeAccessibility.js";
import {
  SmokeRun,
  SMOKE_ENABLED,
  waitForConnection,
  dismissWizardIfOpen,
  smokeBotClient,
} from "./smokeHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
for (const theme of ["dark", "light"] as const) {
  it.skipIf(!SMOKE_ENABLED)(
    "Fleet filters, read-only bot and mobile switcher in " + theme,
    async () => {
      const { port } = await smoke.gateway({
        workspaceRoot: smoke.workspace("fleet"),
        provider: { id: "fixture", complete: async () => ({ content: "Ready", toolCalls: [] }) },
      });
      const page = await smoke.servedPage(port, undefined, (p) =>
        p.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
      );
      await waitForConnection(page, "online");
      await dismissWizardIfOpen(page);
      const client = await smokeBotClient(page);
      const result = await client.call<{ metadata: { revision: number } }>("bots.create", {
        operationId: "reviewer",
        templateId: "writing-coach",
        profile: { id: "reviewer", name: "Review assistant" },
      });
      await client.call("bots.pause", {
        botId: "reviewer",
        expectedRevision: result.metadata.revision,
      });
      await page.getByRole("navigation", { name: "Bot rail" }).getByText("Fleet").click();
      await page.getByLabel("Search bots").fill("Review assistant");
      await page.getByRole("combobox", { name: "Status" }).selectOption("paused");
      await page.getByRole("article").getByText("Open chat", { exact: false }).waitFor();
      expect(await page.getByRole("article").count()).toBe(1);
      expect(await violations(page)).toEqual([]);
      await page.getByText("Open chat", { exact: false }).click();
      await page.getByText(/Read only/).waitFor();
      expect(await page.locator("#chat-message").count()).toBe(0);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: /Switch bot/ }).click();
      await page.getByLabel("Find a bot").fill("primary");
      await page.getByLabel("Find a bot").press("Enter");
      await page.locator("#chat-message").waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390
      );
      expect(await violations(page)).toEqual([]);
    },
    60000
  );
}
