import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
    "Bot resources in " + theme,
    async () => {
      const workspaceRoot = smoke.workspace("studio");
      mkdirSync(join(workspaceRoot, "skills", "summary"), { recursive: true });
      writeFileSync(
        join(workspaceRoot, "skills", "summary", "SKILL.md"),
        `---
name: summary
description: Summarize supplied text.
allowed-tools: fs_read
---

Summarize the supplied text in plain language.
`
      );
      writeFileSync(
        join(workspaceRoot, "echo.vanta.yaml"),
        `apiVersion: vanta.workflows/v1
name: echo
version: "1.0.0"
description: Echo input
inputs:
  message:
    type: string
    required: true
capabilities: []
budget:
  profile: local
  maxSteps: 2
  maxDurationMs: 60000
  maxTokens: 1000
steps:
  - id: echo
    name: Echo
    kind: echo
    inputs:
      text: "{{ inputs.message }}"
    outputSchema:
      type: object
      properties:
        text:
          type: string
outputs:
  schema:
    type: object
    properties:
      text:
        type: string
  values:
    text: "{{ steps.echo.outputs.text }}"
`
      );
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

      await click("Skills");
      await page.getByLabel("Skill ID").fill("summary");
      await click("Attach");
      await click("Disable");
      await button("Enable").waitFor();
      await page.getByLabel("Skill instructions").fill("Use headings.");
      await click("Save configuration");
      await click("Detach");
      await button("Detach").waitFor({ state: "hidden" });
      await click("Automations");
      await page.getByLabel("Automation name").fill("Digest");
      await page.getByLabel("Prompt", { exact: true }).fill("Summarize.");
      await click("Preview schedule");
      await click("Schedule");
      await click("Pause");
      await click("Resume");
      await click("Run now");
      await page.getByRole("dialog").locator("pre").filter({ hasText: "completed" }).waitFor();
      expect(await violations(page)).toEqual([]);
      await click("Workflows");
      await page.getByLabel("Workflow", { exact: true }).selectOption("echo.vanta.yaml");
      await click("Edit as JSON");
      await page.getByLabel("Default inputs (JSON)").fill('{"message":"Sample"}');
      await click("Bind");
      await click("Run workflow");
      await page.getByRole("dialog").locator("pre").filter({ hasText: "completed" }).waitFor();
    },
    90000
  );
