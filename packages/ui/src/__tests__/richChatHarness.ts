import type { LlmProvider } from "@vanta-prime/runtime";
import {
  SmokeRun,
  waitForConnection,
  smokeBotClient,
  dismissWizardIfOpen,
} from "./smokeHarness.js";

export async function openChat(
  smoke: SmokeRun,
  complete: LlmProvider["complete"],
  theme: "dark" | "light" = "dark",
  prepare?: (root: string) => void
) {
  const workspaceRoot = smoke.workspace("rich");
  prepare?.(workspaceRoot);
  const { port } = await smoke.gateway({ workspaceRoot, provider: { id: "fixture", complete } });
  const page = await smoke.servedPage(port, undefined, (p) =>
    p.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
  );
  await waitForConnection(page, "online");
  await dismissWizardIfOpen(page);
  const client = await smokeBotClient(page);
  const botId = "review";
  await client.call("bots.create", {
    templateId: "writing-coach",
    operationId: botId,
    profile: { id: botId, name: "Review assistant" },
  });
  const { sessionId } = await client.call<{ sessionId: string }>("botSessions.create", {
    botId,
    title: "First thread",
  });
  await page
    .getByRole("navigation", { name: "Bot rail" })
    .getByRole("link", { name: /Review assistant/ })
    .waitFor();
  await page.evaluate((id) => {
    location.hash = "#/bots/review/chat/" + id;
  }, sessionId);
  const input = page.locator("#chat-message");
  await page.getByRole("navigation", { name: "Bot conversations" }).waitFor();
  await input.waitFor();
  const send = async (text: string) => {
    await input.fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  };
  return { client, botId, sessionId, input, page, send };
}
