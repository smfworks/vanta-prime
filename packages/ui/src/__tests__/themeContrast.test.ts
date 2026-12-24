import { accents, botAccent } from "../botAccent.js";
import { surfaceRoles } from "../theme.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = fs.readFileSync(path.join(src, "index.css"), "utf8");

type Rgb = [number, number, number];

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block`).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--vp-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!])
  );
}

const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

const mix = (top: Rgb, under: Rgb, alpha: number): Rgb =>
  top.map((value, i) => value * alpha + under[i]! * (1 - alpha)) as Rgb;

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = surfaceRoles;
const TEXT = ["text", "text-secondary"];
const TONES = ["accent", "neutral", "active", "success", "attention", "danger"];

describe.each([
  ["dark", ":root"],
  ["light", ':root[data-theme="light"]'],
])("%s theme", (_name, selector) => {
  const theme = tokens(selector);
  const color = (name: string): Rgb => {
    expect(theme[name], name).toBeDefined();
    return rgb(theme[name]!);
  };

  it("keeps Studio controls and focus outlines legible", () => {
    for (const layer of ["fill", "surface", "raised"])
      expect(contrast(color("text"), color(layer))).toBeGreaterThanOrEqual(4.5);
  });

  it("distinguishes controls and keyboard focus across all layers", () => {
    for (const layer of SURFACES) {
      for (const role of ["focus", "boundary"]) {
        expect(contrast(color(role), color(layer)), role).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("passes WCAG AA for text and status tones on every surface", () => {
    for (const surface of SURFACES) {
      for (const name of [...TEXT, ...TONES]) {
        const ratio = contrast(color(name), color(surface));
        expect(ratio, `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("passes WCAG AA for text inside tinted status boxes", () => {
    for (const surface of SURFACES) {
      for (const tone of TONES) {
        const tinted = mix(color(tone), color(surface), 0.1);
        for (const name of [tone, ...TEXT]) {
          const ratio = contrast(color(name), tinted);
          expect(ratio, `${name} on ${tone} tint over ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("passes WCAG AA for labels on solid fills", () => {
    expect(contrast(color("on-accent"), color("accent"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color("bg"), color("danger"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color("bg"), color("attention"))).toBeGreaterThanOrEqual(4.5);
    // A disabled primary button.
    expect(contrast(color("text-secondary"), color("fill"))).toBeGreaterThanOrEqual(4.5);
  });

  it("passes WCAG AA for a hovered danger button, which has a stronger tint", () => {
    for (const surface of SURFACES) {
      const tinted = mix(color("danger"), color(surface), 0.15);
      expect(contrast(color("danger"), tinted), surface).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("light and dark tokens", () => {
  it("defines the same tokens in both themes", () => {
    expect(Object.keys(tokens(':root[data-theme="light"]')).sort()).toEqual(
      Object.keys(tokens(":root")).sort()
    );
  });

  it("keeps selected and hovered items distinct from the card behind them", () => {
    for (const selector of [":root", ':root[data-theme="light"]']) {
      const theme = tokens(selector);
      expect(theme.fill, selector).not.toBe(theme.surface);
      expect(theme.fill, selector).not.toBe(theme.bg);
    }
  });
});

describe("component colours and typography", () => {
  const files = fs
    .readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => [file, fs.readFileSync(path.join(src, file), "utf8")] as const);

  it("never sets text below 12px", () => {
    for (const [file, text] of files) {
      const small = [...text.matchAll(/text-\[([\d.]+)px\]/g)].filter((m) => Number(m[1]) < 12);
      expect(
        small.map((m) => m[0]),
        file
      ).toEqual([]);
    }
  });

  it("uses semantic tokens, so both themes apply everywhere", () => {
    for (const [file, text] of files) {
      const source = text;
      const fixed =
        source.match(
          /#[0-9a-fA-F]{6}\b|\brgba?\(|\b(?:bg|text|border)-(?:black|white|(?:slate|gray|zinc|neutral|stone|red|orange|amber|green|emerald|cyan|sky|blue)-\d{2,3})\b/g
        ) ?? [];
      expect(fixed, file).toEqual([]);
    }
  });

  it("never dims a disabled control with opacity", () => {
    for (const [file, text] of files) {
      expect(text.match(/\bdisabled:opacity-\S+/g) ?? [], file).toEqual([]);
    }
  });

  it("never dims text with opacity", () => {
    for (const [file, text] of files) {
      expect(text.match(/\btext-vp-[a-z-]+\/[\d[]\S*/g) ?? [], file).toEqual([]);
    }
  });
});

for (const mode of ["dark", "light"] as const) {
  it("keeps avatar details legible in " + mode, () => {
    for (const input of [...Object.values(accents), "#000000", "#ffffff", "invalid"]) {
      const palette = botAccent(input, mode);
      const surface = rgb(palette["--bot-accent-surface"]);
      expect(contrast(rgb(palette["--bot-accent-foreground"]), surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(palette["--bot-accent-border"]), surface)).toBeGreaterThanOrEqual(3);
    }
  });
}
