import type { CSSProperties } from "react";
import type { Bot } from "../../botStore.js";
import { botAccent, accents } from "../../botAccent.js";

export function avatarState(bot?: Partial<Bot>) {
  if (bot?.active?.length) return "thinking";
  if (bot?.latest?.status !== "completed") return "idle";
  return bot.unread ? "happy" : "done";
}

export function BotAvatar({ bot }: { bot: Partial<Bot> }) {
  const state = avatarState(bot);
  const accent = bot.identity?.accentColor ?? accents.sky;
  const light = botAccent(accent, "light");
  const expressions = {
    done: "m15 21 4 4 6-8",
    happy: "M14 20q2-4 4 0m4 0q2-4 4 0m-9 4q3 3 6 0",
    thinking: "M15 21h.1m5 0h.1m5 0h.1",
    idle: "M16 20v2m8-2v2",
  };
  return (
    <svg
      aria-hidden="true"
      data-avatar-state={state}
      viewBox="0 0 40 40"
      className="vp-avatar size-10 shrink-0 rounded-full border"
      style={{ ...botAccent(accent, "dark"),
        "--light-ink": light["--bot-accent-foreground"],
        "--light-tint": light["--bot-accent-surface"],
        "--light-edge": light["--bot-accent-border"],
      } as CSSProperties}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 8v4M6 20v4m28-4v4"/>
      <circle cx="20" cy="7" r="1" />
      <rect x="9" y="12" width="22" height="18" rx="6"/>
      <path
        className={state === "thinking" ? "vp-thinking" : undefined}
        strokeWidth={state === "idle" || state === "thinking" ? 3 : 2}
        d={expressions[state]}
      />
    </svg>
  );
}
