import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { avatarState, BotAvatar } from "../components/bots/BotAvatar.js";
import { Skeleton } from "../components/ui/Skeleton.js";

const run = { sessionId: "thread", botId: "review", runId: "run" };
const latest = { ...run, status: "completed", timestamp: 1 };
it("uses live runs before unread and read completions", () => {
  for (const [bot, state] of [
    [{}, "idle"],
    [{ latest, unread: true }, "happy"],
    [{ latest, unread: false }, "done"],
    [{ latest, active: [run] }, "thinking"],
  ] as const) {
    const data = { ...bot, active: "active" in bot ? [...bot.active] : [] };
    expect(avatarState(data)).toBe(state);
    const svg = renderToStaticMarkup(createElement(BotAvatar, { bot: data }));
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('data-avatar-state="' + state + '"');
  }
});

it("falls back on missing activity and clamps malformed skeleton sizes", () => {
  expect(avatarState()).toBe("idle");
  expect(avatarState({ latest: { ...latest, status: "unknown" } })).toBe("idle");
  for (const rows of [Infinity, NaN, -1, 1e9]) {
    const html = renderToStaticMarkup(createElement(Skeleton, { rows }));
    expect(html.match(/vp-pulse/g)?.length).toBeLessThanOrEqual(12);
  }
});
