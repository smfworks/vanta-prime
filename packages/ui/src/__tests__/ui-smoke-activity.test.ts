import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { AuditLog } from "@vanta-prime/policy";
import type { LlmProvider } from "@vanta-prime/runtime";
import type { Page } from "playwright-core";
import { afterEach, describe, expect, it } from "vitest";
import {
  SMOKE_ENABLED,
  SmokeRun,
  TOKEN,
  collectErrors,
  confirmDialog,
  connectSmokeRpc,
  gotoRoute,
  signIn,
} from "./smokeHarness.js";

const smoke = new SmokeRun();
afterEach(() => smoke.cleanup());

type Rpc = Awaited<ReturnType<typeof connectSmokeRpc>>;

const fitsWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

/** Edits a gateway database behind its back, the way tampering would. */
function tamper(file: string, sql: string): void {
  const require = createRequire(new URL("../../../policy/package.json", import.meta.url));
  const Database = require("better-sqlite3") as new (path: string) => {
    exec(sql: string): void;
    close(): void;
  };
  const db = new Database(file);
  db.exec(sql);
  db.close();
}

/** Calls the tool named in the prompt once, for example `fs_write {"path":"a.txt"}`. */
const scripted: LlmProvider = {
  id: "ui-activity-provider",
  async complete(req) {
    if (req.messages.at(-1)?.role === "tool") return { content: "done", toolCalls: [] };
    const prompt = req.messages.findLast((message) => message.role === "user")?.content ?? "";
    const [, name, args] = /(\w+) (\{.*\})/s.exec(prompt) ?? [];
    return { content: "", toolCalls: [{ id: "call", name: name!, arguments: JSON.parse(args!) }] };
  },
};

const allowWrites = (rpc: Rpc) =>
  rpc("settings.setCapability", {
    key: "filesystem.writeWorkspace",
    enabled: true,
    approval: "allow",
  });

const writeFile = (rpc: Rpc, sessionId: string, file: string, content: string) =>
  rpc("agent.prompt", {
    sessionId,
    prompt: `fs_write ${JSON.stringify({ path: file, content })}`,
  });

describe.skipIf(!SMOKE_ENABLED)("Activity", () => {
  it("filters, pages, inspects and follows the audit log", async () => {
    const workspaceRoot = smoke.workspace("audit");
    const seed = new AuditLog(path.join(workspaceRoot, "vanta.db"));
    for (let i = 1; i <= 120; i += 1) {
      seed.append({
        sessionId: i <= 60 ? "sess_early" : "sess_late",
        agentId: "operator",
        toolName: i % 2 ? "fs_read" : "fs_write",
        hookId: "capability",
        outcome: i % 3 ? "allow" : "block",
        code: i % 3 ? "ALLOWED" : "CAPABILITY_DISABLED",
        reason: JSON.stringify({ path: `file-${i}.txt` }),
      });
    }
    seed.close();
    const gateway = await smoke.gateway({ workspaceRoot });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    const queries: Array<Record<string, unknown>> = [];
    page.on("websocket", (ws) =>
      ws.on("framesent", ({ payload }) => {
        const call = JSON.parse(String(payload)) as { method: string; params?: object };
        if (call.method === "audit.query") queries.push({ ...call.params });
      })
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await signIn(page);
    await gotoRoute(page, "activity/audit");

    const chain = page.locator("[data-audit-chain]");
    await expect.poll(() => chain.innerText()).toMatch(/Verified · 120 events/);
    const rows = page.locator("#audit [data-row]");
    const count = page.locator("[data-audit-count]");
    await expect.poll(() => count.innerText()).toBe("Showing 50 of 120 events");

    // Filters run on the gateway and narrow each other.
    await page.getByLabel("Outcome").selectOption("block");
    await expect.poll(() => count.innerText()).toBe("Showing 40 of 40 matching events");
    await page.getByLabel("Tool", { exact: true }).fill("WRITE");
    await page.getByLabel("Session", { exact: true }).fill("sess_late");
    await page.getByLabel("Time range").selectOption("1h");
    await expect.poll(() => count.innerText()).toBe("Showing 10 of 10 matching events");
    expect(queries.at(-1)).toMatchObject({
      outcome: "block",
      toolName: "WRITE",
      sessionId: "sess_late",
      since: expect.any(String),
    });
    await page.getByLabel("Search", { exact: true }).fill("nothing has this");
    await page.getByText("No matching events").waitFor();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect.poll(() => count.innerText()).toBe("Showing 50 of 120 events");

    // While reading older events, a new one waits without moving anything.
    const scroller = page.locator("[data-audit-scroll]");
    await page.getByRole("button", { name: "Load older events" }).click();
    await expect.poll(() => rows.count()).toBe(100);
    await scroller.evaluate((node) => node.scrollTo({ top: 900 }));
    const view = () =>
      scroller.evaluate((node) => {
        const top = node.getBoundingClientRect().top;
        const first = [...node.querySelectorAll("[data-row]")].find(
          (row) => row.getBoundingClientRect().bottom > top + 40
        )!;
        return [node.scrollTop, first.getAttribute("data-row"), first.getBoundingClientRect().top];
      });
    const before = await view();
    await rpc("settings.setCapability", { key: "filesystem.readWorkspace", enabled: true });
    const pill = page.getByRole("button", { name: "1 new event — jump to top" });
    await pill.waitFor();
    expect(await view()).toEqual(before);
    // Older pages still join without a gap or a duplicate.
    await page.getByRole("button", { name: "Load older events" }).click();
    await expect.poll(() => rows.count()).toBe(120);
    await pill.click();
    await expect.poll(() => rows.count()).toBe(121);
    expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
    expect(await rows.evaluateAll((list) => list.map((row) => Number(row.getAttribute("data-row"))))).toEqual(
      Array.from({ length: 121 }, (_, index) => 121 - index)
    );
    // At the top, new events simply appear.
    await rpc("settings.setCapability", { key: "filesystem.readWorkspace", enabled: false });
    await expect.poll(() => rows.first().getAttribute("data-row")).toBe("122");
    expect(await page.locator("[data-audit-pending]").count()).toBe(0);
    expect(await chain.innerText()).toContain("2 events since");
    await page.getByRole("button", { name: "Re-verify chain" }).click();
    await expect.poll(() => chain.innerText()).toMatch(/Verified · 122 events/);

    // Export covers the loaded events.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export JSON" }).click(),
    ]);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8")) as unknown[];
    expect(exported).toHaveLength(122);

    // The keyboard reaches a row, opens it, and gets its place back.
    await rows.first().focus();
    await page.keyboard.press("j");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Audit event #120" });
    await drawer.waitFor();
    const detail = await drawer.innerText();
    const { events } = (await rpc("audit.query", { cursor: 121, limit: 1 })) as {
      events: Array<{ prevHash: string; entryHash: string }>;
    };
    for (const fact of [
      "fs_write was blocked.",
      "CAPABILITY_DISABLED",
      "file-120.txt",
      events[0]!.prevHash,
      events[0]!.entryHash,
    ]) {
      expect(detail).toContain(fact);
    }
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-row"))).toBe("120");

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await fitsWidth(page)).toBe(true);
    await rows.nth(2).click();
    await drawer.getByRole("link", { name: "Open session" }).click();
    await page.waitForURL(/#\/chat\/sess_late$/);
    await drawer.waitFor({ state: "hidden" });
    rpc.close();
    expect(errors.page).toEqual([]);
  }, 90_000);

  it("takes an improvement from probe to approval to rollback", async () => {
    const workspaceRoot = smoke.workspace("pipeline");
    const skill = (line: string) =>
      `---\nname: foo\ndescription: Draft a short summary from workspace notes.\n---\n\n${line}\n`;
    const file = path.join(workspaceRoot, "skills", "foo", "SKILL.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, skill("Write a summary."));
    const gateway = await smoke.gateway({ workspaceRoot, provider: scripted });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await allowWrites(rpc);
    await rpc("settings.setCapability", {
      key: "skills.selfModify",
      enabled: true,
      approval: "allow",
    });
    await writeFile(rpc, "sess_bad", "broken.json", "{not json");
    const { evidence } = (await rpc("evidence.list")) as {
      evidence: Array<{ record: { evidenceId: string; evidenceSha256: string } }>;
    };
    const { evidenceId, evidenceSha256 } = evidence[0]!.record;
    const evidenceRefs = [{ evidenceId, evidenceSha256 }];
    await rpc("improve.lessons.record", {
      scope: "skill",
      failureClass: "bad_input",
      title: "Validate JSON after writing it",
      pattern: "Malformed JSON",
      guidance: "Read the file back and parse it.",
      evidenceRefs,
    });
    const propose = async (line: string): Promise<string> => {
      const { candidate } = (await rpc("improve.candidates.propose", {
        targetKind: "skill",
        targetPath: "skills/foo/SKILL.md",
        candidateContent: skill(line),
        evidenceRefs,
      })) as { candidate: { candidateId: string } };
      return candidate.candidateId;
    };
    const first = await propose("Write a summary with dated headings.");
    const second = await propose("Write a summary with numbered headings.");

    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);
    await gotoRoute(page, "activity/improve");
    const stage = (id: string) =>
      page.locator(`[data-pipeline-stage="${id}"]`).getAttribute("data-count");
    expect(
      await page.locator("[data-pipeline-stage] .font-medium").allInnerTexts()
    ).toEqual(["Evidence", "Lesson", "Candidate", "Probe", "Your approval", "Shadow", "Active"]);
    expect(await stage("evidence")).toBe("1");
    expect(await stage("lesson")).toBe("1");
    expect(await stage("probe")).toBe("2");

    // The card leads with the problem. Ids stay in the details.
    const card = page.locator(`[data-candidate-id="${first}"]`);
    expect(await card.innerText()).toContain("Validate JSON after writing it");
    expect(await card.innerText()).not.toContain(first);
    await card.click();
    const detail = page.locator(`[data-candidate-detail="${first}"]`);
    await detail.locator('[data-diff-line="add"]').filter({ hasText: "dated headings" }).waitFor();
    expect(await detail.locator("[data-untrusted]").innerText()).toContain("Untrusted source");
    expect(await detail.locator("[data-gate-reasons]").innerText()).toContain(
      "Candidate has not passed a linked probe."
    );
    expect(await detail.getByRole("button", { name: "Approve", exact: true }).count()).toBe(0);
    expect(await detail.getByText(first, { exact: true }).isVisible()).toBe(false);

    await detail.getByRole("button", { name: "Probe", exact: true }).click();
    const approve = detail.getByRole("button", { name: "Approve", exact: true });
    await approve.waitFor({ timeout: 30_000 });
    expect(await detail.locator("[data-probe-result]").innerText()).toContain("Probe passed.");
    await expect.poll(() => stage("approval")).toBe("1");
    expect(fs.readFileSync(file, "utf8")).toContain("Write a summary.");

    await approve.click();
    const dialog = page.getByRole("dialog", { name: "Approve this improvement?" });
    expect(await dialog.innerText()).toContain(first);
    await confirmDialog(page, "Approve this improvement?", "Approve");
    await expect.poll(() => stage("shadow")).toBe("1");
    expect(fs.readFileSync(file, "utf8")).toContain("dated headings");

    // A second change to the same file has to wait, and the page says why.
    await page.locator(`[data-candidate-id="${second}"]`).click();
    const other = page.locator(`[data-candidate-detail="${second}"]`);
    await other.getByRole("button", { name: "Probe", exact: true }).click();
    await other.locator('[data-next-action="approve"]').waitFor({ timeout: 30_000 });
    expect(await other.locator('[data-next-action="approve"]').isDisabled()).toBe(true);
    await expect
      .poll(() => other.locator("[data-gate-reasons]").innerText())
      .toContain("Another improvement to skills/foo/SKILL.md is live.");

    // Other Activity views point back here.
    await gotoRoute(page, "activity/snapshots");
    await page.getByRole("link", { name: "Review improvements" }).click();
    await page.locator('main[data-route="activity/improve"]').waitFor();
    await card.click();
    await detail.getByRole("button", { name: "Roll back", exact: true }).click();
    const rollback = page.getByRole("dialog", { name: "Roll back this improvement?" });
    expect(await rollback.innerText()).toContain(first);
    expect(await rollback.innerText()).toContain("skills/foo/SKILL.md");
    await page.keyboard.press("Escape");
    await rollback.waitFor({ state: "hidden" });
    expect(fs.readFileSync(file, "utf8")).toContain("dated headings");
    await detail.getByRole("button", { name: "Roll back", exact: true }).click();
    await confirmDialog(page, "Roll back this improvement?", "Roll back");
    await expect.poll(() => fs.readFileSync(file, "utf8")).toBe(skill("Write a summary."));
    await expect.poll(() => stage("shadow")).toBe("0");
    await detail.getByText("Rolled back: manual operator rollback").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await fitsWidth(page)).toBe(true);
    rpc.close();
    expect(errors.page).toEqual([]);
  }, 120_000);

  it("draws nested steps with timing, errors and an unknown cost", async () => {
    const gateway = await smoke.gateway({ workspaceRoot: smoke.workspace("trace") });
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    const span = (
      spanId: string,
      parentSpanId: string | null,
      start: number,
      durationMs: number,
      extra: object = {}
    ) => ({
      spanId,
      runId: "run-trace",
      parentSpanId,
      agentId: "operator",
      component: "runtime",
      operation: spanId,
      status: "ok",
      startedAt: new Date(base + start).toISOString(),
      endedAt: new Date(base + start + durationMs).toISOString(),
      durationMs,
      attributes: {},
      ...extra,
    });
    const spans = [
      span("agent.prompt", null, 0, 2000),
      span("model.call", "agent.prompt", 500, 1000, { attributes: { model: "example-model" } }),
      span("tool.call", "model.call", 1000, 250, {
        status: "error",
        attributes: { toolName: "web_fetch", error: "Host example.com timed out" },
      }),
    ];
    const empty = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, estimatedCostUsd: 0, records: 0 };
    const stubs: Record<string, unknown> = {
      "observability.timeline.list": { spans },
      "observability.timeline.getRun": { runId: "run-trace", spans, usage: [], totals: empty },
    };
    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await page.routeWebSocket(/127\.0\.0\.1/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const { id, method } = JSON.parse(String(message)) as { id: number; method: string };
        if (stubs[method]) ws.send(JSON.stringify({ jsonrpc: "2.0", id, result: stubs[method] }));
        else server.send(message);
      });
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await signIn(page);
    await gotoRoute(page, "activity/observability");

    const trace = page.locator('[data-trace="run-trace"]');
    await trace.waitFor();
    const steps = trace.locator("[data-observe-span]");
    expect(await steps.evaluateAll((list) => list.map((li) => li.getAttribute("data-depth")))).toEqual(
      ["0", "1", "2"]
    );
    expect(await trace.locator("[data-trace-duration]").innerText()).toBe("2 s");
    expect(await trace.locator("[data-span-duration]").allInnerTexts()).toEqual(["2 s", "1 s", "250 ms"]);
    const bar = (index: number) =>
      steps.nth(index).locator("[data-span-bar]").evaluate((node) => {
        const own = node.getBoundingClientRect();
        const track = node.parentElement!.getBoundingClientRect();
        return [(own.left - track.left) / track.width, own.width / track.width].map(
          (value) => Math.round(value * 100) / 100
        );
      });
    expect([await bar(0), await bar(1)]).toEqual([
      [0, 1],
      [0.25, 0.5],
    ]);
    const failed = steps.nth(2);
    expect(await failed.innerText()).toContain("web_fetch");
    expect(await failed.innerText()).toContain("Error");
    expect(await failed.locator("[data-span-error]").innerText()).toBe("Host example.com timed out");

    // Nothing recorded a cost, so none is claimed.
    expect(await trace.locator("[data-trace-cost]").innerText()).toBe("unknown");
    expect(await page.locator("[data-observe-stat='cost']").innerText()).toContain("unknown");
    expect(await page.locator("#observe").innerText()).not.toContain("$0");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await fitsWidth(page)).toBe(true);
    expect(errors.page).toEqual([]);
  }, 60_000);

  it("guides recovery with only the steps the gateway accepts", async () => {
    const workspaceRoot = smoke.workspace("recovery");
    const file = path.join(workspaceRoot, "notes.txt");
    fs.writeFileSync(file, "original\n");
    const gateway = await smoke.gateway({ workspaceRoot, provider: scripted });
    const rpc = await connectSmokeRpc(gateway.port, TOKEN);
    await allowWrites(rpc);
    await rpc("sources.ingest", { id: "SRC-109", title: "Policy", text: "Two people must agree." });
    await writeFile(rpc, "sess_notes", "notes.txt", "changed\n");
    expect(fs.readFileSync(file, "utf8")).toBe("changed\n");
    const { snapshots } = (await rpc("snapshot.list")) as {
      snapshots: Array<{ id: string; path: string }>;
    };
    const snapshot = snapshots.find((item) => item.path === "notes.txt")!;

    const page = await smoke.page(gateway.port);
    const errors = collectErrors(page);
    await signIn(page);
    await gotoRoute(page, "library/skills");
    expect(await page.getByText("Integrity lockdown").count()).toBe(0);
    tamper(path.join(workspaceRoot, "sources.db"), "UPDATE sources SET hashed_content = 'x'");
    await rpc("integrity.check");

    const banner = page.getByRole("alert").filter({ hasText: "Integrity lockdown" });
    await banner.waitFor();
    await banner.getByRole("button", { name: "Recovery steps" }).click();
    const guide = page.getByRole("dialog", { name: "Recover from the lockdown" });
    await guide.getByText("Sources: fails").waitFor();
    const text = await guide.innerText();
    for (const fact of ["SRC-109", "Agent replies and tool use", "Audit log: passes", "sources.db"]) {
      expect(text).toContain(fact);
    }
    expect(text).not.toContain("vanta.db");
    await guide.getByRole("button", { name: "Re-check integrity" }).click();
    await guide.getByText(/^Checked /).waitFor();

    // This restore really works during the lockdown, once it is confirmed.
    await guide.getByRole("button", { name: "Restore notes.txt" }).click();
    const dialog = page.getByRole("dialog", { name: "Restore this snapshot?" });
    expect(await dialog.innerText()).toContain(snapshot.id);
    expect(await dialog.innerText()).toContain("notes.txt");
    await confirmDialog(page, "Restore this snapshot?", "Cancel");
    expect(fs.readFileSync(file, "utf8")).toBe("changed\n");
    await guide.getByRole("button", { name: "Restore notes.txt" }).click();
    await confirmDialog(page, "Restore this snapshot?", "Restore");
    await expect.poll(() => fs.readFileSync(file, "utf8")).toBe("original\n");

    // With a broken audit log the gateway refuses restores, so none is offered.
    tamper(
      path.join(workspaceRoot, "vanta.db"),
      "UPDATE audit_events SET reason = 'edited' WHERE id = 1"
    );
    expect(await rpc("snapshot.restore", { snapshotId: snapshot.id })).toMatchObject({
      restored: false,
    });
    await guide.getByRole("button", { name: "Re-check integrity" }).click();
    await guide.locator('[data-recovery-restore="blocked"]').waitFor();
    expect(await guide.getByRole("button", { name: /^Restore/ }).count()).toBe(0);
    expect(await guide.innerText()).toContain("event #1");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await fitsWidth(page)).toBe(true);
    await page.keyboard.press("Escape");
    await guide.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1440, height: 900 });

    await gotoRoute(page, "activity/snapshots");
    const restore = page.locator(`[data-snapshot="${snapshot.id}"]`).getByRole("button", { name: "Restore" });
    expect(await restore.isDisabled()).toBe(true);
    await gotoRoute(page, "activity/audit");
    const chain = page.locator('[data-audit-chain="broken"]');
    await chain.waitFor();
    expect(await chain.innerText()).toContain("Verification failed at event #1");
    rpc.close();
    expect(errors.page).toEqual([]);
  }, 90_000);
});
