import { botAccent, accents } from "../../botAccent.js";

export function Avatar({ name, accent = accents.sky, size = 40, status }: {
  name: string;
  accent?: string;
  size?: 32 | 40 | 64;
  status?: "online" | "offline" | "busy";
}) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("");
  const dark = botAccent(accent, "dark");
  const light = botAccent(accent, "light");
  return (
    <span role="img" aria-label={status ? `${name}, ${status}` : name}
      className="vp-avatar relative inline-flex shrink-0 rounded-full border"
      style={{ width: size, height: size, ...dark,
        "--light-ink": light["--bot-accent-foreground"],
        "--light-tint": light["--bot-accent-surface"],
        "--light-edge": light["--bot-accent-border"],
      } as React.CSSProperties}>
      <svg viewBox="0 0 40 40" aria-hidden="true" fill="currentColor">
        <text x="20" y="25" textAnchor="middle" fontSize="15" fontWeight="600">{initials.toUpperCase() || "◇"}</text>
      </svg>
      {status && <span aria-hidden="true" className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-vp-surface text-xs text-vp-text">
        {{ online: "✓", offline: "○", busy: "…" }[status]}
      </span>}
    </span>
  );
}
