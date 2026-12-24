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
    "Bot bundles in " + theme,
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
        page
          .getByRole("dialog")
          .last()
          .getByRole(
            [
              "Identity",
              "Persona",
              "Lifecycle",
              "Import/Export",
              "Skills",
              "Automations",
              "Workflows",
            ].includes(name)
              ? "tab"
              : "button",
            { name, exact: true }
          );
      const click = (name: string) => button(name).click();

      await client.call("bots.create", {
        templateId: "writing-coach",
        operationId: "review",
        profile: { id: "review", name: "Review assistant" },
      });
      await page
        .getByRole("navigation", { name: "Bot rail" })
        .getByRole("link", { name: /Review assistant/ })
        .click();
      await page.getByRole("button", { name: "Open Studio" }).click();
      await button("Identity").waitFor();

      await click("Import/Export");
      await page.getByLabel("Bundle manifest").fill("{}");
      await click("Validate and preview");
      await page.getByRole("dialog").getByRole("alert").waitFor();
      await click("Export JSON");
      await expect
        .poll(() => page.getByLabel("Bundle manifest").inputValue())
        .toContain("BotBundle");
      await click("Validate and preview");
      await button("Apply import").waitFor();
      expect(await violations(page)).toEqual([]);
      await click("Apply import");
      await page.waitForURL(/\/studio$/);
      await click("Lifecycle");
      await click("Clone");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      expect((await client.call<{ bots: unknown[] }>("bots.list")).bots).toHaveLength(4);
    },
    90000
  );
