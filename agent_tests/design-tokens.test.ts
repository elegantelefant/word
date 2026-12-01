// ABOUTME: The pane's tokens file carries the web app's light design tokens, value for value.
// ABOUTME: Expected values are copied from the monorepo at origin/dev; each list cites its file and lines.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";

const css = readFileSync(resolve(__dirname, "../src/tokens.css"), "utf-8");

// elefant_monorepo frontend/apps/nuxt/app/assets/css/theme.css:149-211 (:root)
const LIGHT: Record<string, string> = {
  "--background": "#F7FBFC",
  "--foreground": "#132C35",
  "--card": "#ffffff",
  "--card-foreground": "#132C35",
  "--primary": "#030213",
  "--primary-foreground": "#F7FBFC",
  "--link": "#030213",
  "--muted": "#D5E6EB",
  "--muted-foreground": "#1F3C46",
  "--accent": "#166D7E",
  "--accent-foreground": "#E9FBFF",
  "--destructive": "#984637",
  "--destructive-foreground": "#FDF8F8",
  "--warning": "#B45309",
  "--success": "#1F7656",
  "--info": "#236A8E",
  "--border": "#B7D1D9",
  "--input": "#C6DDE4",
  "--ring": "#030213",
  "--radius": "0.75rem",
};

// elefant_monorepo frontend/apps/nuxt/app/assets/css/theme.css:41-44 and :61
const THEME: Record<string, string> = {
  "--radius-sm": "calc(var(--radius) - 4px)",
  "--radius-md": "calc(var(--radius) - 2px)",
  "--radius-lg": "var(--radius)",
  "--radius-xl": "calc(var(--radius) + 4px)",
  "--font-body": "'DM Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
};

/** The declarations of the first `selector {…}` block after `from`, as name → value. */
function block(selector: string, from = 0): Record<string, string> {
  const start = css.indexOf(`${selector} {`, from);
  if (start < 0) throw new Error(`no ${selector} block in tokens.css`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
  );
}

const light = block(":root");
const theme = block("@theme inline");

describe("pane tokens equal the web app's", () => {
  it.each(Object.entries(LIGHT))("light %s is %s", (name, value) => {
    expect(light[name]).toBe(value);
  });

  it.each(Object.entries(THEME))("theme %s is %s", (name, value) => {
    expect(theme[name]).toBe(value);
  });

  // Dark follows Word's and Teams' own theme (#152), never the computer's setting: until then, light only.
  it("ships no dark theme keyed to the computer's setting", () => {
    expect(css).not.toContain("prefers-color-scheme");
  });
});

describe("the pane uses the tokens", () => {
  const index = readFileSync(resolve(__dirname, "../src/index.css"), "utf-8");

  it("index.css imports the tokens file", () => {
    expect(index).toContain('@import "./tokens.css";');
  });

  it("the body takes its colours and font from the tokens", () => {
    expect(index).toMatch(/body\s*\{[^}]*font-family: var\(--font-body\);[^}]*color: var\(--foreground\);[^}]*background: var\(--background\);/);
  });

  const sources = readdirSync(resolve(__dirname, "../src"), { recursive: true, encoding: "utf-8" })
    .filter((f) => /\.(tsx?|html)$/.test(f))
    .map((f) => ({ f, text: readFileSync(resolve(__dirname, "../src", f), "utf-8") }));
  const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
  // A hex colour sits in a string or after a colon; "#116" in a comment is an issue number.
  const RAW = new RegExp(`\\b(?:bg|text|border|ring|fill|stroke|outline|divide|from|to|via|placeholder|accent|shadow)-(?:white|black|(?:${PALETTE})-\\d{2,3})\\b|(?<=["'\\x60]|:\\s?)#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\\b|\\b(?:rgba?|hsla?)\\(`, "g");

  // The web app's own rule (theme.css: "keep raw … utilities out of templates"): sources name tokens, not palette shades.
  it("no source draws with a raw palette shade or a raw colour value", () => {
    const raw = sources.flatMap(({ f, text }) => [...text.matchAll(RAW)].map(([m]) => `${f}: ${m}`));
    expect(raw).toEqual([]);
  });

  // text-warning on a warning tint is 4.21:1 (10%) and 3.93:1 (15%) on the light background, under 4.5:1;
  // foreground on the same tints is 12.24:1 and 11.42:1.
  it("warning tints carry foreground text, for at least 4.5:1", () => {
    const low = sources.flatMap(({ f, text }) => [...text.matchAll(/\btext-warning\b/g)].map(() => f));
    expect(low).toEqual([]);
  });
});
