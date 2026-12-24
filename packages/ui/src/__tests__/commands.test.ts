import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  CHORD_TIMEOUT_MS,
  createShortcutMatcher,
  filterCommands,
  isModalOpen,
  isTypingTarget,
  modifierLabel,
  navigationCommands,
  nextListIndex,
  scoreCommand,
  shortcutHelp,
  type Command,
  type KeyPress,
} from "../commands.js";
import { nextTabIndex } from "../components/ui/Tabs.js";
import { CONSOLE_AREAS } from "../consoleNav.js";
import { consoleCommands, type ConsoleCommandContext } from "../consoleCommands.js";
import { describeCron } from "../cronText.js";
import { describeRouteMatch, explainImportProblem, slugify } from "../phase7Ui.js";
import { parseRoute } from "../router.js";
import {
  THEME_STORAGE_KEY,
  createThemeController,
  parseThemePreference,
  resolveTheme,
} from "../theme.js";
import {
  missingWorkflowInputs,
  setWorkflowInput,
  workflowInputFields,
} from "../workflowsUi.js";

const noop = (): void => undefined;

function context(patch: Partial<ConsoleCommandContext> = {}): ConsoleCommandContext {
  return {
    modifier: "Ctrl",
    sessionId: "s1",
    sessions: Array.from({ length: 9 }, (_, i) => ({ id: `s${i + 1}`, title: `Chat number ${i + 1}` })),
    presets: [
      { id: "observer", label: "Observer", summary: "Read only", current: true },
      { id: "builder", label: "Builder", summary: "Writes files", current: false },
    ],
    theme: "system",
    regulatoryReady: true,
    regulatoryOn: false,
    activeSubagents: 2,
    persistentRunActive: true,
    go: noop,
    openSession: noop,
    setTheme: noop,
    newChat: noop,
    focusComposer: noop,
    showShortcuts: noop,
    verifyAudit: noop,
    refreshAll: noop,
    checkProviders: noop,
    checkIntegrity: noop,
    openWizard: noop,
    confirm: {
      preset: noop,
      regulatory: noop,
      stopSubagents: noop,
      stopPersistentRun: noop,
      signOut: noop,
    },
    ...patch,
  };
}

const best = (query: string): string | undefined =>
  filterCommands(consoleCommands(context()), query)[0]?.commands[0]?.id;

describe("command palette", () => {
  it("reaches every view, with a hash that opens exactly that view", () => {
    const go = vi.fn<(hash: string) => void>();
    const commands = navigationCommands(go, "s1");
    const views = CONSOLE_AREAS.flatMap((area) => area.views.map((view) => `${area.id}/${view.id}`));
    expect(commands.map((command) => command.id)).toEqual(views.map((view) => `go:${view}`));
    commands.forEach((command, index) => {
      command.run();
      const route = parseRoute(go.mock.lastCall![0]);
      expect(`${route.area}/${route.view}`).toBe(views[index]);
    });
    expect(parseRoute(go.mock.calls[0]![0]).sessionId).toBe("s1");
  });

  it("finds commands by prefix, by other names, and by loose spelling", () => {
    expect(best("aud")).toBe("go:activity/audit");
    expect(best("observability")).toBe("go:activity/observability");
    expect(best("capabilities")).toBe("go:settings/capabilities");
    expect(best("cron")).toBe("go:automate/schedules");
    expect(best("light")).toBe("theme:light");
    expect(best("builder")).toBe("preset:builder");
    expect(best("sgnd")).toBe("go:library/indexes");
    expect(best("settings channels")).toBe("go:settings/channels");
    expect(best("doctor")).toBe("do:check-providers");
    expect(best("zzzz")).toBeUndefined();
  });

  it("ranks an exact name above a prefix, and a prefix above other words", () => {
    const command = (label: string, keywords = ""): Command => ({
      id: label,
      group: "Go to",
      label,
      keywords,
      run: noop,
    });
    const scores = [
      command("Audit"),
      command("Audit log"),
      command("Verify audit"),
      command("History", "audit"),
      command("Sources"),
    ].map((item) => scoreCommand(item, "audit"));
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(scores).size).toBe(scores.length);
    expect(scores.at(-1)).toBe(0);
  });

  it("shows only recent chats until a search asks for more", () => {
    const chats = (query: string) =>
      filterCommands(consoleCommands(context()), query).find((s) => s.group === "Chats")?.commands;
    expect(chats("")).toHaveLength(6);
    expect(chats("chat number")).toHaveLength(9);
    expect(chats("number 9")?.[0]?.id).toBe("chat:s9");
  });

  it("routes every risky command through a confirmation", () => {
    const confirm = {
      preset: vi.fn(),
      regulatory: vi.fn(),
      stopSubagents: vi.fn(),
      stopPersistentRun: vi.fn(),
      signOut: vi.fn(),
    };
    // Safe actions may run directly. Anything not listed here must confirm.
    const direct = vi.fn();
    const commands = consoleCommands(
      context({
        confirm,
        newChat: direct,
        focusComposer: direct,
        showShortcuts: direct,
        verifyAudit: direct,
        refreshAll: direct,
        checkProviders: direct,
        checkIntegrity: direct,
        openWizard: direct,
      })
    ).filter((command) => command.group === "Actions" || command.group === "Permission presets");
    for (const command of commands) {
      const before = direct.mock.calls.length;
      command.run();
      // An ellipsis promises a confirmation, so the two must agree.
      expect(direct.mock.calls.length > before, command.label).toBe(!command.label.endsWith("…"));
    }
    expect(confirm.preset.mock.calls).toEqual([["observer"], ["builder"]]);
    for (const call of [confirm.regulatory, confirm.stopSubagents, confirm.stopPersistentRun, confirm.signOut]) {
      expect(call).toHaveBeenCalledOnce();
    }
    expect(commands.some((command) => /approve/i.test(command.label))).toBe(false);
  });

  it("offers stop commands only while there is something to stop", () => {
    const ids = consoleCommands(
      context({ activeSubagents: 0, persistentRunActive: false, regulatoryReady: false })
    ).map((command) => command.id);
    expect(ids).not.toContain("do:stop-subagents");
    expect(ids).not.toContain("do:stop-persistent");
    expect(ids).not.toContain("do:regulatory");
  });
});

describe("shortcuts", () => {
  const free = { typing: false, modalOpen: false };
  const typing = { typing: true, modalOpen: false };
  const modal = { typing: false, modalOpen: true };
  const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({ key, ...extra });

  it("recognises fields, and editable regions, as typing", () => {
    // Stands in for an element: closest() matches when any listed selector fits.
    const inside = (selector: string) => ({
      closest: (list: string) => (list.split(", ").includes(selector) ? {} : null),
    });
    for (const selector of ["input", "textarea", "select"]) {
      expect(isTypingTarget(inside(selector)), selector).toBe(true);
    }
    expect(isTypingTarget(inside('[contenteditable]:not([contenteditable="false"])'))).toBe(true);
    expect(isTypingTarget({ isContentEditable: true })).toBe(true);
    expect(isTypingTarget(inside("button"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({})).toBe(false);
  });

  it("detects an open dialog", () => {
    expect(isModalOpen({ querySelector: () => ({}) as Element })).toBe(true);
    expect(isModalOpen({ querySelector: () => null })).toBe(false);
  });

  it("suppresses single keys and chords while typing or in a dialog", () => {
    for (const where of [typing, modal]) {
      const match = createShortcutMatcher(() => 0);
      for (const key of ["/", "?", "j", "k", "g", "a", "c"]) {
        expect(match(press(key), where), key).toBeNull();
      }
    }
  });

  it("opens the palette from anywhere, and a new chat from anywhere but a dialog", () => {
    const match = createShortcutMatcher(() => 0);
    for (const where of [free, typing, modal]) {
      expect(match(press("k", { ctrlKey: true }), where)).toEqual({ type: "palette" });
      expect(match(press("K", { metaKey: true }), where)).toEqual({ type: "palette" });
    }
    const newChat = press("O", { ctrlKey: true, shiftKey: true });
    expect(match(newChat, free)).toEqual({ type: "new-chat" });
    expect(match(newChat, typing)).toEqual({ type: "new-chat" });
    expect(match(newChat, modal)).toBeNull();
    expect(match(press("o", { ctrlKey: true }), free)).toBeNull();
    expect(match(press("k", { ctrlKey: true, repeat: true }), free)).toBeNull();
  });

  it("goes to each area with G and its letter", () => {
    const match = createShortcutMatcher(() => 0);
    for (const [key, area] of Object.entries({
      c: "chat",
      a: "activity",
      u: "automate",
      l: "library",
      s: "settings",
    })) {
      expect(match(press(key), free), `${key} alone`).toBeNull();
      expect(match(press("g"), free)).toBeNull();
      expect(match(press(key), free)).toEqual({ type: "go", area });
    }
  });

  it("forgets a chord after its timeout, another key, or a move into a field", () => {
    let now = 0;
    const match = createShortcutMatcher(() => now);
    match(press("g"), free);
    now = CHORD_TIMEOUT_MS + 1;
    expect(match(press("a"), free)).toBeNull();

    match(press("g"), free);
    match(press("x"), free);
    expect(match(press("a"), free)).toBeNull();

    match(press("g"), free);
    expect(match(press("a"), typing)).toBeNull();
    expect(match(press("a"), free)).toBeNull();

    match(press("g"), free);
    match(press("Shift"), free);
    expect(match(press("A", { shiftKey: true }), free)).toEqual({ type: "go", area: "activity" });
  });

  it("moves with J and K, stopping at both ends", () => {
    const match = createShortcutMatcher(() => 0);
    expect(match(press("j"), free)).toEqual({ type: "move", step: 1 });
    expect(match(press("k", { repeat: true }), free)).toEqual({ type: "move", step: -1 });
    expect(nextListIndex(-1, 3, 1)).toBe(0);
    expect(nextListIndex(0, 3, 1)).toBe(1);
    expect(nextListIndex(2, 3, 1)).toBe(2);
    expect(nextListIndex(0, 3, -1)).toBe(0);
    expect(nextListIndex(-1, 0, 1)).toBe(-1);
  });

  it("has no shortcut that approves", () => {
    const labels = shortcutHelp("Ctrl").flatMap((section) => section.items.map((item) => item.label));
    expect(labels.filter((label) => /approve/i.test(label))).toEqual([]);
    const match = createShortcutMatcher(() => 0);
    for (const key of ["a", "y", "Enter", " "]) expect(match(press(key), free)).toBeNull();
  });

  it("names the modifier for the keyboard in use", () => {
    expect(modifierLabel("MacIntel")).toBe("⌘");
    expect(modifierLabel("Linux x86_64")).toBe("Ctrl");
  });

  it("moves between tabs with arrows, Home and End", () => {
    expect(nextTabIndex("ArrowRight", 2, 3)).toBe(0);
    expect(nextTabIndex("ArrowLeft", 0, 3)).toBe(2);
    expect(nextTabIndex("Home", 2, 3)).toBe(0);
    expect(nextTabIndex("End", 0, 3)).toBe(2);
    expect(nextTabIndex("ArrowDown", 0, 3)).toBeNull();
  });
});

describe("theme", () => {
  function setup(saved: string | null, systemIsLight = false) {
    const values = new Map(saved === null ? [] : [[THEME_STORAGE_KEY, saved]]);
    const scheme = { matches: systemIsLight, listener: noop };
    const applied: string[] = [];
    const theme = createThemeController({
      storage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => void values.set(key, value),
      },
      systemScheme: {
        get matches() {
          return scheme.matches;
        },
        addEventListener: (_type, listener) => void (scheme.listener = listener),
      },
      apply: (next) => applied.push(next),
    });
    return { theme, values, scheme, applied };
  }

  it("resolves each choice, and treats anything unknown as system", () => {
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    for (const value of [null, undefined, "", "sepia", "system"]) {
      expect(parseThemePreference(value)).toBe("system");
    }
  });

  it("applies and saves a choice, and tells listeners", () => {
    const { theme, values, applied } = setup(null);
    const listener = vi.fn();
    const stop = theme.subscribe(listener);
    theme.set("light");
    expect(theme.get()).toBe("light");
    expect(values.get(THEME_STORAGE_KEY)).toBe("light");
    expect(applied).toEqual(["dark", "light"]);
    expect(listener).toHaveBeenCalledOnce();
    stop();
    theme.set("dark");
    expect(listener).toHaveBeenCalledOnce();
  });

  it("follows the system only while set to system", () => {
    const { theme, scheme, applied } = setup("system");
    scheme.matches = true;
    scheme.listener();
    expect(applied).toEqual(["dark", "light"]);
    theme.set("dark");
    scheme.listener();
    expect(applied.at(-1)).toBe("dark");
  });

  it("still works when storage is blocked", () => {
    const blocked = (): never => {
      throw new Error("blocked");
    };
    const applied: string[] = [];
    const theme = createThemeController({
      storage: { getItem: blocked, setItem: blocked },
      systemScheme: { matches: true, addEventListener: noop },
      apply: (next) => applied.push(next),
    });
    theme.set("dark");
    expect(applied).toEqual(["light", "dark"]);
  });

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

  it("agrees with the script that runs before the first paint", () => {
    const script = fs.readFileSync(path.join(root, "public/theme-init.js"), "utf8");
    for (const saved of ["dark", "light", "system", "sepia", null]) {
      for (const light of [true, false]) {
        const set = vi.fn();
        vm.runInNewContext(script, {
          localStorage: { getItem: (key: string) => (key === THEME_STORAGE_KEY ? saved : null) },
          matchMedia: () => ({ matches: light }),
          document: { documentElement: { setAttribute: set } },
        });
        expect(set).toHaveBeenCalledWith("data-theme", resolveTheme(parseThemePreference(saved), light));
      }
    }
  });

  it("loads that script as a blocking file, and has no inline script", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.map((script) => script[2]!.trim())).toEqual(["", ""]);
    expect(scripts[0]![1]!.trim()).toBe('src="/theme-init.js"');
    expect(html.indexOf("theme-init.js")).toBeLessThan(html.indexOf("</head>"));
  });
});

describe("schedule descriptions", () => {
  it.each([
    ["* * * * *", "Every minute"],
    ["*/15 * * * *", "Every 15 minutes"],
    ["0 * * * *", "Every hour, on the hour"],
    ["30 */6 * * *", "Every 6 hours, at 30 minutes past (UTC)"],
    ["0 2 * * *", "Every day at 02:00 (UTC)"],
    ["0 9 * * 1-5", "Monday to Friday at 09:00 (UTC)"],
    ["5 9,17 * * mon,wed", "Every Monday and Wednesday at 09:05 and 17:05 (UTC)"],
    ["0 8 * * 7", "Every Sunday at 08:00 (UTC)"],
    ["0 6 1 * *", "On day 1 of every month at 06:00 (UTC)"],
    ["0 0 25 dec *", "On day 25 of December at 00:00 (UTC)"],
    ["@daily", "Every day at 00:00 (UTC)"],
  ])("describes %s", (expr, text) => {
    expect(describeCron(expr)).toEqual({ kind: "described", text });
  });

  it("does not claim to understand unusual schedules", () => {
    // Uneven steps, seconds, special symbols, and a date combined with a weekday.
    for (const expr of ["*/45 * * * *", "0 0 2 * * *", "0 2 L * *", "0 2 1 * 1", "0 */5 * * *"]) {
      expect(describeCron(expr).kind, expr).toBe("custom");
    }
  });

  it("explains what is wrong with an invalid schedule", () => {
    expect(describeCron("0 25 * * *")).toEqual({
      kind: "invalid",
      reason: "“25” is not a valid hour.",
    });
    for (const expr of ["", "0 2 * *", "x * * * *", "0 2 0 * *", "5-1 * * * *"]) {
      expect(describeCron(expr).kind, expr).toBe("invalid");
    }
  });
});

describe("generated workflow inputs", () => {
  const fields = workflowInputFields({
    message: { type: "string", description: "What to say." },
    count: { type: "integer", default: 3 },
    loud: { type: "boolean", required: false },
    tone: { type: "string", schema: { enum: ["calm", "bright"] } },
    tags: { type: "array", required: false },
  });

  it("builds one field per declared input", () => {
    expect(fields.map((field) => [field.name, field.kind, field.required])).toEqual([
      ["message", "text", true],
      ["count", "number", false],
      ["loud", "choice", false],
      ["tone", "choice", true],
      ["tags", "json", false],
    ]);
    expect(fields[1]!.hint).toBe("Uses 3 if left empty.");
    expect(fields[2]!.options).toEqual([
      { value: "true", label: "Yes" },
      { value: "false", label: "No" },
    ]);
    expect(workflowInputFields(undefined)).toEqual([]);
  });

  it("keeps the JSON as the only record, and removes cleared values", () => {
    const json = setWorkflowInput(setWorkflowInput("{}", "message", "hi"), "loud", false);
    expect(JSON.parse(json)).toEqual({ message: "hi", loud: false });
    expect(JSON.parse(setWorkflowInput(json, "message", undefined))).toEqual({ loud: false });
    expect(missingWorkflowInputs(fields, json)).toEqual(["tone"]);
  });
});

describe("agents and signed skills", () => {
  it("describes what a routing rule matches", () => {
    expect(describeRouteMatch({ default: true })).toBe("Any message");
    expect(describeRouteMatch({ topic: "releases", intent: "ask" })).toBe(
      "When topic is “releases” and intent is “ask”"
    );
    expect(slugify("  Release Notes & QA! ")).toBe("release-notes-qa");
  });

  it("explains refusals, and never hides one it does not know", () => {
    const untrusted = explainImportProblem("INDEX_UNTRUSTED_KEY: key 'other' is not trusted.");
    expect(untrusted.code).toBe("INDEX_UNTRUSTED_KEY");
    expect(untrusted.title).toMatch(/not trusted/);
    expect(explainImportProblem("", "INDEX_DIGEST_MISMATCH").title).toMatch(/differ/);
    expect(explainImportProblem("disk is full")).toMatchObject({ help: "disk is full", code: "" });
  });
});

import { switchBotsKey } from "../commands.js";
it("requires the bot switcher modifiers", () => {
  const event = { ctrlKey: true, shiftKey: true, metaKey: false, key: "B", altKey: false };
  expect(switchBotsKey(event)).toBe(true);
  expect(switchBotsKey({ ...event, shiftKey: false })).toBe(false);
});
