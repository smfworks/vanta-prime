import { expect, it } from "vitest";
import { accents, botAccent } from "../botAccent.js";

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const value = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

for (const theme of ["dark", "light"] as const) {
  it.each([...Object.values(accents), "#000000", "#ffffff", "#777777", "#00ff00"])(
    `${theme} identity contrast for %s`, (input) => {
      const roles = botAccent(input, theme);
      const background = luminance(roles["--bot-accent-surface"]);
      for (const role of ["foreground", "indicator", "border"] as const) {
        const ink = luminance(roles[`--bot-accent-${role}`]);
        const ratio = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
        expect(ratio).toBeGreaterThanOrEqual(role === "foreground" ? 4.5 : 3);
      }
    }
  );
}

it("rejects arbitrary CSS", () => {
  expect(botAccent("var(--vp-danger)", "dark")).toEqual(botAccent(accents.sky, "dark"));
});
