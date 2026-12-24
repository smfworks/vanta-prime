import type { ResolvedTheme } from "./theme.js";

export const accents = {
  sky: "#38bdf8", indigo: "#818cf8", violet: "#a78bfa", teal: "#2dd4bf",
  emerald: "#34d399", amber: "#fbbf24", rose: "#fb7185", slate: "#94a3b8",
};

function mix(source: string, target: number, fraction: number) {
  return "#" + [1, 3, 5].map((index) => {
    const channel = parseInt(source.slice(index, index + 2), 16);
    return Math.round(channel + (target - channel) * fraction).toString(16).padStart(2, "0");
  }).join("");
}

// Bound every channel independently. Even white on dark and black on light
// stay within the same tested luminance envelope as the curated palette.
export function botAccent(input: string, theme: ResolvedTheme) {
  const source = /^#[a-f0-9]{6}$/i.test(input) ? input : accents.sky;
  const dark = theme === "dark";
  const foreground = mix(source, dark ? 255 : 0, 0.65);
  return {
    "--bot-accent-source": source,
    "--bot-accent-foreground": foreground,
    "--bot-accent-surface": mix(source, dark ? 16 : 255, 0.88),
    "--bot-accent-border": mix(source, dark ? 255 : 0, 0.55),
    "--bot-accent-indicator": foreground,
  };
}
