import { it, expect, afterEach } from "vitest";
import { violations } from "./smokeAccessibility.js";
import {
  SmokeRun,
  SMOKE_ENABLED,
  waitForConnection,
  smokeBotClient,
  dismissWizardIfOpen,
} from "./smokeHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
for (const theme of ["dark", "light"] as const)
  it.skipIf(!SMOKE_ENABLED)(
    "Bot wizard in " + theme,
    async () => {
      const workspaceRoot = smoke.workspace("studio");

      const { port } = await smoke.gateway({
        workspaceRoot,
        provider: { id: "fixture", complete: async () => ({ content: "Ready", toolCalls: [] }) },
      });
      const page = await smoke.servedPage(port, undefined, (p) =>
        p.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
      );
      await waitForConnection(page, "online");
      await dismissWizardIfOpen(page);
      const client = await smokeBotClient(page);
      const button = (name: string) =>
        page.getByRole("dialog").last().getByRole("button", { name, exact: true });
      const click = (name: string) => button(name).click();

      for (const name of [
        "Blank Bot",
        "Research Analyst",
        "Code Reviewer",
        "Ops Monitor",
        "Writing Coach",
      ]) {
        await page.evaluate(() => {
          location.hash = "#/fleet";
        });
        await page.getByRole("button", { name: "Create bot", exact: true }).click();
        await click(name);
        await click("Next");
        if (name === "Blank Bot")
          await page.getByLabel("Name", { exact: true }).fill("Custom assistant");
        await click("Next");
        await click("Next");
        await click("Next");
        await button("Create and open chat").waitFor();
        expect(await violations(page)).toEqual([]);
        await click("Create and open chat");
        await page.getByRole("button", { name: "Open Studio" }).waitFor();
      }
      expect((await client.call<{ bots: unknown[] }>("bots.list")).bots).toHaveLength(6);
    },
    90000
  );
