// ABOUTME: The pane's tokens file carries the web app's light and dark design tokens, value for value.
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

// elefant_monorepo frontend/apps/nuxt/app/assets/css/theme.css:333-376 (.dark)
const DARK: Record<string, string> = {
  "--background": "#08141A",
  "--foreground": "#E3F3F8",
  "--card": "#0F1F27",
  "--card-foreground": "#E3F3F8",
  "--primary": "#030213",
  "--primary-foreground": "#F7FBFC",
  "--link": "#7E82C4",
  "--muted": "#132630",
  "--muted-foreground": "#BBD8E2",
  "--accent": "#49C2E2",
  "--accent-foreground": "#041015",
  "--destructive": "#F06A5C",
  "--destructive-foreground": "#041015",
  "--warning": "#FBBF24",
  "--success": "#7CC4A0",
  "--info": "#6FB0DC",
  "--border": "rgba(227, 243, 248, 0.1)",
  "--input": "#1B4151",
  "--ring": "#7E82C4",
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
const dark = block(":root.dark");
const theme = block("@theme inline");

describe("pane tokens equal the web app's", () => {
  it.each(Object.entries(LIGHT))("light %s is %s", (name, value) => {
    expect(light[name]).toBe(value);
  });

  it.each(Object.entries(DARK))("dark %s is %s", (name, value) => {
    expect(dark[name]).toBe(value);
  });

  // The `dark` class on <html> is set from the host's theme (src/lib/theme.ts); dark: utilities key on it.
  it("the dark: variant keys on the dark class", () => {
    expect(css).toContain("@custom-variant dark (&:where(.dark, .dark *));");
  });

  it.each(Object.entries(THEME))("theme %s is %s", (name, value) => {
    expect(theme[name]).toBe(value);
  });

  // Dark follows Word's, Outlook's and Teams' own theme (#152), never the computer's setting.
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

  // --primary is near-black in both themes, so in dark the fill flips as the web app's button does (ui/button/index.ts:14).
  it("every primary button flips its fill in dark", () => {
    const fixed = sources.flatMap(({ f, text }) =>
      [...text.matchAll(/className="([^"]*\bbg-primary\b[^"]*)"/g)]
        .filter(([, cls]) => !/\bdark:bg-primary-foreground\b/.test(cls) || !/\bdark:text-primary\b/.test(cls))
        .map(() => f));
    expect(fixed).toEqual([]);
  });

  // Dark --link on an accent tint is 3.53:1 to 4.44:1; foreground there is 11.07:1 or more.
  it("accent tints carry foreground text, for at least 4.5:1 in dark", () => {
    const low = sources.flatMap(({ f, text }) =>
      [...text.matchAll(/"[^"]*\bbg-accent\/\d+[^"]*"/g)].filter(([cls]) => /\btext-link\b/.test(cls)).map(() => f));
    expect(low).toEqual([]);
  });

  // Faded destructive text is 3.31:1 (/70) and 3.96:1 (/80) on the dark card, 3.36:1 and 4.16:1 in light.
  it("destructive text is never faded", () => {
    const low = sources.flatMap(({ f, text }) => [...text.matchAll(/\btext-destructive\/\d+/g)].map(() => f));
    expect(low).toEqual([]);
  });
});
