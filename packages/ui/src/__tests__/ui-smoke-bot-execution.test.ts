import { it, expect, afterEach } from "vitest";
import {
  SmokeRun,
  SMOKE_ENABLED,
  waitForConnection,
  smokeBotClient,
  dismissWizardIfOpen,
  gotoRoute,
} from "./smokeHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
it.skipIf(!SMOKE_ENABLED)(
  "scoped execution leaves the connected console stream and draft alone",
  async () => {
    const gateway = await smoke.gateway({
      workspaceRoot: smoke.workspace("bots"),
      provider: {
        id: "test",
        complete: async (req) => {
          req.onTextDelta?.("scoped output");
          return { content: "scoped output", toolCalls: [] };
        },
      },
    });
    const frames: string[] = [];
    const page = await smoke.servedPage(gateway.port, undefined, (p) => {
      p.on("websocket", (socket) =>
        socket.on("framereceived", (frame) => frames.push(String(frame.payload)))
      );
    });
    await waitForConnection(page, "online");
    await dismissWizardIfOpen(page);
    await gotoRoute(page, "chat");
    const input = page.getByPlaceholder("Give Vanta Prime a task…");
    await input.fill("operator draft");
    const client = await smokeBotClient(page);
    const [a, b] = await Promise.all(
      ["alpha", "beta"].map(async (botId) => {
        await client.call("bots.create", {
          templateId: "writing-coach",
          operationId: botId,
          profile: { id: botId },
        });
        const { sessionId } = await client.call<{ sessionId: string }>(
          "botSessions.create",
          { botId }
        );
        const identity = await client.call<Record<string, string>>("botChat.send", {
          botId,
          sessionId,
          clientMessageId: "one",
          prompt: "Scoped request",
        });
        await expect
          .poll(
            async () =>
              (await client.call<{ status: string }>("botChat.reconcile", identity))
                .status
          )
          .toBe("completed");
        return identity;
      })
    );
    await expect(
      client.call("botSessions.get", { botId: a.botId, sessionId: b.sessionId })
    ).rejects.toMatchObject({ code: "BOT_SCOPE_MISMATCH" });
    expect(frames.join("")).not.toContain("scoped output");
    expect(await input.inputValue()).toBe("operator draft");
  },
  30000
);
