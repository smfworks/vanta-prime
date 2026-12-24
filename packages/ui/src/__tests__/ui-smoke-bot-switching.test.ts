import { afterEach, it, expect } from "vitest";
import {
  SmokeRun,
  SMOKE_ENABLED,
  waitForConnection,
  dismissWizardIfOpen,
  smokeBotClient,
  gotoRoute,
} from "./smokeHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
it.skipIf(!SMOKE_ENABLED)(
  "isolates drafts and streaming replies through keyboard and history navigation",
  async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { port } = await smoke.gateway({
      workspaceRoot: smoke.workspace("switch"),
      provider: {
        id: "fixture",
        complete: async (req) => {
          req.onTextDelta?.("Partial reply");
          await gate;
          return { content: "Finished reply", toolCalls: [] };
        },
      },
    });
    try {
      const page = await smoke.servedPage(port);
      await page.setViewportSize({ width: 1280, height: 800 });
      await waitForConnection(page, "online");
      await dismissWizardIfOpen(page);
      const client = await smokeBotClient(page);
      for (const id of ["alpha", "beta", "gamma"])
        await client.call("bots.create", {
          operationId: id,
          templateId: "writing-coach",
          profile: { id, name: id + " assistant" },
        });
      const input = page.locator("#chat-message");
      const rail = page.getByRole("navigation", { name: "Bot rail" });
      await rail.getByRole("link", { name: /gamma assistant/ }).waitFor();
      async function select(id: string) {
        await page.keyboard.press("Control+Shift+B");
        await page.getByLabel("Find a bot").waitFor();
        await page.keyboard.type(id);
        await page.keyboard.press("Enter");
        await page.getByRole("heading", { name: new RegExp(id + " assistant") }).waitFor();
      }
      await select("alpha");
      await input.fill("Start turn");
      await input.press("Enter");
      await page.getByText("Partial reply", { exact: true }).waitFor();
      await select("beta");
      expect(await input.inputValue()).toBe("");
      await input.fill("Private draft");
      await select("gamma");
      expect(await input.inputValue()).toBe("");
      await page.goBack();
      await expect.poll(() => input.inputValue()).toBe("Private draft");
      await page.goForward();
      await expect.poll(() => input.inputValue()).toBe("");
      await select("alpha");
      await page.getByText("Partial reply", { exact: true }).waitFor();
      await select("beta");
      finish();
      await rail.getByRole("link", { name: /alpha assistant.*unread/ }).waitFor();
      expect(await input.inputValue()).toBe("Private draft");
      expect(await page.getByText("Finished reply").count()).toBe(0);
      await select("alpha");
      await page.getByText("Finished reply", { exact: true }).waitFor();
      expect(
        await page.getByRole("log", { name: "Conversation" }).evaluate((n) => n.clientWidth)
      ).toBeGreaterThanOrEqual(680);
      await gotoRoute(page, "chat/legacy-thread");
      await page.getByRole("heading", { name: "Chat", exact: true }).waitFor();
      expect(await input.inputValue()).toBe("");
    } finally {
      finish();
    }
  },
  60000
);
