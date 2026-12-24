import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import type { LlmProvider } from "@vanta-prime/runtime";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  connectSmokeRpc,
  dismissWizardIfOpen,
  gotoRoute,
  signIn,
  waitForConnection,
} from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

type Request = Parameters<LlmProvider["complete"]>[0];
type Reply = Awaited<ReturnType<LlmProvider["complete"]>>;

/** Lets a test decide exactly when the provider continues. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function provider(respond: (prompt: string, req: Request) => Promise<Reply> | Reply): LlmProvider {
  return {
    id: "ui-chat-provider",
    complete: async (req) => {
      const prompt = req.messages.findLast((message) => message.role === "user")?.content ?? "";
      return respond(prompt, req);
    },
  };
}

const text = (content: string): Reply => ({ content, toolCalls: [] });
const call = (name: string, args: Record<string, unknown>): Reply => ({
  content: "",
  toolCalls: [{ id: `call-${name}`, name, arguments: args }],
});
const afterTool = (req: Request): boolean => req.messages.at(-1)?.role === "tool";

const composer = (page: Page) => page.getByRole("textbox", { name: "Message" });
const stream = (page: Page) => page.locator("#stream");
const send = async (page: Page, prompt: string): Promise<void> => {
  await composer(page).fill(prompt);
  await composer(page).press("Enter");
};
const waitForText = (page: Page, value: string) =>
  stream(page).getByText(value).first().waitFor({ state: "visible", timeout: 10_000 });
const activeSession = (page: Page) =>
  page.evaluate(() => window.localStorage.getItem("vp_active_session") ?? "");
const messages = async (page: Page): Promise<string[]> =>
  (await stream(page).locator("[data-message-role]").allInnerTexts()).map((item) =>
    item.split("\n").filter(Boolean).at(-1)!.trim()
  );

describe.skipIf(!SMOKE_ENABLED)("Flagship chat", () => {
  it("streams a reply, shows tool success and a policy block, and survives a reload", async () => {
    const workspaceRoot = smoke.workspace("chat");
    fs.writeFileSync(path.join(workspaceRoot, "README.md"), "workspace readme body\n");
    const finish = gate();
    const gateway = await smoke.gateway({
      workspaceRoot,
      provider: provider(async (prompt, req) => {
        if (prompt.includes("stream")) {
          req.onTextDelta?.("first half");
          await finish.wait;
          return text("first half and second half");
        }
        if (afterTool(req)) return text(prompt.includes("shell") ? "shell refused" : "read done");
        return prompt.includes("shell")
          ? call("shell_exec", { command: "ls" })
          : call("fs_read", { path: "README.md" });
      }),
    });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "allow",
    });
    rpc.close();
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);
    expect(await page.locator("[data-posture]").innerText()).toContain("1 capability on");

    await send(page, "please stream");
    const live = page.getByLabel("Streaming assistant response");
    await live.getByText("first half").waitFor({ state: "visible", timeout: 10_000 });
    finish.open();
    await waitForText(page, "first half and second half");
    await live.waitFor({ state: "hidden" });
    await stream(page)
      .locator("[data-turn-footer]")
      .getByText(/^\d+\.\ds$/)
      .waitFor();

    await send(page, "read it");
    await waitForText(page, "read done");
    const read = stream(page).locator('[data-tool-step="fs_read"]');
    expect(await read.getAttribute("data-state")).toBe("completed");
    expect(await read.innerText()).toMatch(/Read README\.md\s+allowed\s+\d+\.\ds/);
    expect(await read.locator("[data-step-output]").count()).toBe(0);
    await read.getByRole("button", { expanded: false }).click();
    expect(await read.locator("[data-step-output]").innerText()).toContain("workspace readme body");
    await read.getByRole("button", { name: "Open in inspector" }).click();
    const inspector = page.locator("#inspector");
    await inspector.getByText("workspace readme body").waitFor({ state: "visible" });
    for (const tab of ["Sources", "Files", "Cost"]) {
      await inspector.getByRole("tab", { name: tab }).click();
      await inspector.getByRole("tab", { name: tab, selected: true }).waitFor();
    }
    await inspector.getByRole("button", { name: "Close inspector" }).click();

    await send(page, "use the shell");
    await waitForText(page, "shell refused");
    const shell = stream(page).locator('[data-tool-step="shell_exec"]');
    expect(await shell.getAttribute("data-state")).toBe("blocked");
    expect(await shell.innerText()).toContain("shell.localExec");

    const expected = [
      "please stream",
      "first half and second half",
      "read it",
      "read done",
      "use the shell",
      "shell refused",
    ];
    await expect.poll(() => messages(page)).toEqual(expected);
    const row = page.locator(`[data-session-id="${await activeSession(page)}"]`);
    await expect.poll(() => row.innerText()).toContain("please stream");
    expect(await row.innerText()).toContain("just now");
    expect(await row.innerText()).not.toContain("sess_");

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForConnection(page, "online");
    await dismissWizardIfOpen(page);
    await expect.poll(() => messages(page)).toEqual(expected);
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("keeps sessions apart when switching mid-turn, and stops only the visible one", async () => {
    const alpha = gate();
    const beta = gate();
    const workspaceRoot = smoke.workspace("switch");
    const gateway = await smoke.gateway({
      workspaceRoot,
      provider: provider(async (prompt, req) => {
        const name = prompt.includes("alpha") ? "alpha" : "beta";
        req.onTextDelta?.(`${name} started`);
        await Promise.race([
          name === "alpha" ? alpha.wait : beta.wait,
          new Promise<void>((_, reject) => {
            req.signal?.addEventListener("abort", () => {
              reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            });
          }),
        ]);
        req.onTextDelta?.(`, ${name} continued`);
        return text(`${name} finished`);
      }),
    });
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);

    await send(page, "run alpha");
    await waitForText(page, "alpha started");
    const alphaId = await activeSession(page);
    await composer(page).fill("alpha draft");

    await page.getByRole("button", { name: "New session" }).click();
    await stream(page).getByText("Ready for your first task").waitFor({ state: "visible" });
    expect(await composer(page).inputValue()).toBe("");
    await send(page, "run beta");
    await waitForText(page, "beta started");
    const betaId = await activeSession(page);
    expect(betaId).not.toBe(alphaId);
    expect(await stream(page).innerText()).not.toContain("alpha");

    // Escape closes an open dialog first. Only then does it stop the turn.
    await page.getByRole("button", { name: "Setup wizard" }).click();
    await page.getByRole("dialog", { name: "Setup Wizard" }).waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await dismissWizardIfOpen(page);
    expect(await page.locator('[data-turn="running"]').count()).toBe(1);
    await composer(page).press("Escape");
    await waitForText(page, "Turn cancelled.");
    await expect.poll(() => messages(page)).toEqual(["run beta", "beta started"]);

    // Alpha has no saved row until its turn ends, so return to it by address.
    await gotoRoute(page, `chat/${alphaId}`);
    await waitForText(page, "alpha started");
    expect(await stream(page).innerText()).not.toContain("beta");
    expect(await composer(page).inputValue()).toBe("alpha draft");
    await page.getByRole("button", { name: "Stop" }).waitFor({ state: "visible" });
    await gotoRoute(page, `chat/${betaId}`);
    alpha.open();
    await page.locator(`[data-session-id="${alphaId}"]`).waitFor({ timeout: 10_000 });
    expect(await stream(page).innerText()).not.toContain("alpha");
    await page.locator(`[data-session-id="${alphaId}"]`).click();
    await expect.poll(() => messages(page)).toEqual(["run alpha", "alpha finished"]);
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("restores a failed message with its image, and sends it again on retry", async () => {
    let broken = true;
    const images: number[] = [];
    const workspaceRoot = smoke.workspace("retry");
    const gateway = await smoke.gateway({
      workspaceRoot,
      provider: provider((prompt, req) => {
        const parts = JSON.stringify(req.messages);
        images.push(parts.includes("data:image/png") || parts.includes('"image"') ? 1 : 0);
        if (broken) throw new Error("provider offline");
        return text(`answered ${prompt.split("\n").length} lines`);
      }),
    });
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);

    const box = composer(page);
    await box.fill("line one");
    await box.press("Shift+Enter");
    await box.pressSequentially("line two");
    expect(await box.inputValue()).toBe("line one\nline two");
    await box.evaluate((node) => {
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "pasted.png", { type: "image/png" }));
      node.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
      );
    });
    await page.getByRole("list", { name: "Attached images" }).waitFor({ state: "visible" });
    await page.locator("[data-vision-notice]").getByText("No vision provider").waitFor();

    await box.press("Enter");
    const failure = page.locator("[data-failed-send]");
    await failure.waitFor({ state: "visible", timeout: 10_000 });
    expect(await failure.innerText()).toContain("provider offline");
    expect(await box.inputValue()).toBe("line one\nline two");
    expect(await page.getByRole("list", { name: "Attached images" }).count()).toBe(1);

    broken = false;
    await failure.getByRole("button", { name: "Retry" }).click();
    await waitForText(page, "answered");
    expect(await failure.count()).toBe(0);
    expect(await box.inputValue()).toBe("");
    expect(await page.getByRole("list", { name: "Attached images" }).count()).toBe(0);
    expect(images).toEqual([1, 1]);
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("renders markdown safely and only follows output from the bottom", async () => {
    const markdown = [
      "# Report heading",
      "",
      "- item one",
      "- item two",
      "",
      "> quoted line",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| cell-a | cell-b |",
      "",
      "Use `inline code` and [a safe link](https://example.com/docs).",
      "[bad link](javascript:window.__pwned=1) [console link](#/settings/capabilities)",
      "",
      "![tracking pixel](https://images.example.com/leak.png?data=secret)",
      "",
      '<img src="https://images.example.com/raw.png" onerror="window.__pwned=1">',
      "<script>window.__pwned=1</script>",
      "",
      "```ts",
      "const answer = 42;",
      "```",
    ].join("\n");
    const more = gate();
    const workspaceRoot = smoke.workspace("markdown");
    const gateway = await smoke.gateway({
      workspaceRoot,
      provider: provider(async (prompt, req) => {
        if (!prompt.includes("long")) return text(markdown);
        const body = Array.from({ length: 80 }, (_, index) => `Paragraph ${index}`).join("\n\n");
        req.onTextDelta?.(body);
        await more.wait;
        return text(`${body}\n\nThe very end`);
      }),
    });
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    const remote: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("example.com")) remote.push(request.url());
    });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await signIn(page);

    await send(page, "report");
    const body = stream(page).locator(".vp-markdown");
    await body.getByRole("heading", { name: "Report heading" }).waitFor({ timeout: 10_000 });
    expect(await body.locator("ul > li").count()).toBe(2);
    expect(await body.locator("blockquote").innerText()).toContain("quoted line");
    expect(await body.locator("td").allInnerTexts()).toEqual(["cell-a", "cell-b"]);

    const link = body.getByRole("link", { name: "a safe link" });
    expect(await link.getAttribute("href")).toBe("https://example.com/docs");
    expect(await link.getAttribute("target")).toBe("_blank");
    expect(await link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(await body.getByRole("link", { name: /bad link|console link/ }).count()).toBe(0);

    expect(await body.locator("img, script").count()).toBe(0);
    expect(await body.locator("[data-blocked-image]").innerText()).toContain("tracking pixel");
    expect(await body.innerText()).toContain("<script>");
    expect(await page.evaluate(() => "__pwned" in window)).toBe(false);
    expect(remote).toEqual([]);

    await body.getByRole("button", { name: "Wrap" }).click();
    expect(await body.locator("[data-code-block] code").innerText()).toBe("const answer = 42;");
    await body.locator("[data-code-block]").getByRole("button", { name: "Copy" }).click();
    await body.getByRole("button", { name: "Copied" }).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("const answer = 42;");

    await send(page, "long answer");
    const scroller = page.locator("[data-chat-scroller]");
    const fromBottom = () =>
      scroller.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    await waitForText(page, "Paragraph 79");
    await expect.poll(fromBottom).toBeLessThan(5);
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    const jump = page.getByRole("button", { name: "Jump to latest" });
    await jump.waitFor({ state: "visible" });
    more.open();
    await stream(page).getByText("The very end").waitFor({ state: "attached", timeout: 10_000 });
    expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
    await jump.click();
    await expect.poll(fromBottom).toBeLessThan(5);
    await jump.waitFor({ state: "hidden" });
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("explains disabled suggestions, and keeps chat usable at 390px with an approval pending", async () => {
    const workspaceRoot = smoke.workspace("mobile");
    fs.writeFileSync(path.join(workspaceRoot, "README.md"), "body\n");
    const gateway = await smoke.gateway({
      workspaceRoot,
      approvalTimeoutMs: 20_000,
      provider: provider((_, req) =>
        afterTool(req) ? text("denied reply") : call("fs_read", { path: "README.md" })
      ),
    });
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);
    const suggestion = page.getByRole("button", { name: "Summarize README.md in this workspace" });
    await suggestion.waitFor({ state: "visible" });
    expect(await suggestion.isDisabled()).toBe(true);
    expect(
      await page.getByRole("link", { name: "Turn it on in Settings" }).getAttribute("href")
    ).toBe("#/settings/capabilities");
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await rpc("settings.setCapability", {
      key: "filesystem.readWorkspace",
      enabled: true,
      approval: "ask",
    });
    rpc.close();
    await expect.poll(() => suggestion.isEnabled()).toBe(true);
    await suggestion.click();
    expect(await composer(page).inputValue()).toBe("Summarize README.md in this workspace");

    await page.setViewportSize({ width: 390, height: 844 });
    await composer(page).press("Enter");
    const step = stream(page).locator('[data-tool-step="fs_read"][data-state="waiting"]');
    await step.waitFor({ state: "visible", timeout: 10_000 });
    const chat = (await stream(page).boundingBox())!;
    expect(chat.height).toBeGreaterThan(350);
    // One card, inside the conversation, with both answers in view.
    expect(await page.locator("#approval-banner").count()).toBe(0);
    expect(await page.locator("[data-approval]").count()).toBe(1);
    for (const name of ["Deny", "Approve once"]) {
      const button = (await step.getByRole("button", { name, exact: true }).boundingBox())!;
      expect(button.y).toBeGreaterThanOrEqual(chat.y);
      expect(button.y + button.height).toBeLessThanOrEqual(chat.y + chat.height);
      expect(button.x + button.width).toBeLessThanOrEqual(390);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
      )
    ).toBe(true);
    await step.getByRole("button", { name: /^Deny/ }).click();
    await waitForText(page, "denied reply");
    const denied = stream(page).locator('[data-tool-step="fs_read"]');
    expect(await denied.getAttribute("data-state")).toBe("blocked");
    expect(await denied.innerText()).toContain("The operator denied this request.");
    expect(errors.page).toEqual([]);
  }, 60_000);
});
