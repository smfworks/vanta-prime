import { afterEach, expect, it } from "vitest";
import { SmokeRun, SMOKE_ENABLED } from "./smokeHarness.js";
import { openChat } from "./richChatHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
it.skipIf(!SMOKE_ENABLED)(
  "resumes without resubmission and Escape persists partial output",
  async () => {
    let calls = 0;
    const { page, send, input } = await openChat(smoke, async (req) => {
      calls++;
      req.onTextDelta?.("Partial output");
      await new Promise<void>((resolve) =>
        req.signal?.addEventListener("abort", () => resolve(), { once: true })
      );
      return { content: "late", toolCalls: [] };
    });
    await send("Start");
    await page.getByText("Partial output", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("Partial output", { exact: true }).waitFor();
    await input.fill("Next draft");
    await input.press("Escape");
    await page.getByText("Stopped", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("Partial output", { exact: true }).waitFor();
    expect(await input.inputValue()).toBe("Next draft");
    expect(calls).toBe(1);
  },
  45000
);
