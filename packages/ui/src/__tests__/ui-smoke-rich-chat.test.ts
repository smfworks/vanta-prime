import { afterEach, expect, it } from "vitest";
import { SmokeRun, SMOKE_ENABLED } from "./smokeHarness.js";
import { openChat } from "./richChatHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
import { violations } from "./smokeAccessibility.js";
for (const theme of ["dark", "light"] as const)
  it.skipIf(!SMOKE_ENABLED)(
    "renders safe output, quotes and routine badges in " + theme,
    async () => {
      const content = "## Result\n\n```diff\n-old\n+new\n```\n\n- [x] Complete";
      const { page, input, send, client, botId } = await openChat(
        smoke,
        async () => ({ content, toolCalls: [] }),
        theme
      );
      await send("Report");
      await page.locator("[data-code-block]").waitFor();
      await page.getByRole("button", { name: "Collapse diff" }).click();
      expect(await page.locator("[data-diff-view]").count()).toBe(0);
      await page.getByRole("button", { name: "Expand diff" }).click();
      await page.locator("[data-diff-view]").waitFor();
      await page.getByText("Output artifact", { exact: false }).click();
      await page.getByText(/Source run/).waitFor();
      await page.getByRole("button", { name: "Reply with quote" }).last().click();
      expect(await input.inputValue()).toContain("> ## Result");
      expect(await input.evaluate((n) => document.activeElement === n)).toBe(true);
      expect(await violations(page)).toEqual([]);
      const job = await client.call<{ id: string }>("automations.create", {
        botId,
        name: "Scheduled review",
        trigger: { kind: "interval", everySeconds: 600 },
        action: { kind: "prompt", prompt: "review" },
      });
      await client.call("automations.trigger", { botId, jobId: job.id, operationId: "once" });
      await page.getByRole("link", { name: "Scheduled review" }).click();
      await page.getByText("Routine", { exact: true }).first().waitFor();
    },
    60000
  );
