import { afterEach, expect, it } from "vitest";
import { SmokeRun, SMOKE_ENABLED } from "./smokeHarness.js";
import { openChat } from "./richChatHarness.js";
const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

it.skipIf(!SMOKE_ENABLED)(
  "attaches documents and selects a skill and workflow",
  async () => {
    const { page, input, client, botId } = await openChat(
      smoke,
      async () => ({ content: "Ready", toolCalls: [] }),
      "light",
      (workspaceRoot) => {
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
      }
    );
    await page
      .getByLabel("Attach files")
      .setInputFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("notes") });
    await page.getByRole("button", { name: "Remove notes.md" }).click();
    await client.call("botSkills.attach", { botId, skillId: "summary", source: "shared" });
    await client.call("botWorkflows.bind", { botId, workflowId: "echo.vanta.yaml" });
    await input.fill("Durable draft");
    await page.reload();
    await expect.poll(() => input.inputValue()).toBe("Durable draft");
    await input.fill("/skill");
    await page.getByRole("button", { name: "/Skill summary" }).click();
    expect(await input.inputValue()).toContain("Use skill summary");
    await input.fill("/workflow");
    await page.getByRole("button", { name: "/Workflow echo.vanta.yaml" }).click();
    await page.getByLabel(/inputs \(JSON\)/).fill('{"message":"sample"}');
    await page.getByRole("button", { name: "Run workflow" }).click();
    await page.locator("pre").filter({ hasText: "completed" }).waitFor();
  },
  60000
);
