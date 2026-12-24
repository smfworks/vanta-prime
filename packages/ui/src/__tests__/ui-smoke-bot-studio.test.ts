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
    "Bot studio in " + theme,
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

      await page.getByLabel("Name", { exact: true }).fill("Updated assistant");
      await click("Save changes");
      await button("Save changes").waitFor({ state: "hidden" });
      await click("Persona");
      const text = page.getByLabel("System instructions (SOUL)");
      await text.fill("Explain the evidence.");
      await client.call("bots.update", {
        botId: "review",
        expectedRevision: 2,
        patch: { name: "Concurrent edit" },
      });
      await click("Save changes");
      await page.getByText(/Your edits are still here/).waitFor();
      expect(await text.inputValue()).toBe("Explain the evidence.");
      expect(await violations(page)).toEqual([]);
      page.once("dialog", (d) => d.accept());
      await click("Discard and reload");
      await button("Reload").waitFor();
      await click("Lifecycle");
      await click("Archive");
      await click("Restore paused");
      await click("Archive");
      await page.getByLabel(/Type review/).fill("review");
      await click("Delete bot");
      await page.getByLabel("Search bots").waitFor();
    },
    90000
  );
