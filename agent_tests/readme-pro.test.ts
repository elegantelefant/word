// ABOUTME: Tests that README.md says Elefant Pro sign-in is available with approved wording (#91).
// ABOUTME: Reads README.md as text from the repo root.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const readme = readFileSync(resolve(process.cwd(), "README.md"), "utf8");

/** A section from its heading up to the next ## or ### heading. */
const section = (heading: string) => {
  const start = readme.indexOf(`${heading}\n`);
  if (start < 0) return "";
  const rest = readme.slice(start + heading.length);
  const end = rest.search(/\n#{2,3} /);
  return heading + (end < 0 ? rest : rest.slice(0, end));
};

describe("README Elefant Pro wording (#91)", () => {
  it("does not say Pro sign-in is not yet available", () => {
    expect(readme).not.toMatch(/not yet available/i);
  });

  it("matches the approved Features line", () => {
    const features = section("## Features").split("\n");
    expect(features).toContain(
      "- Use your own Gemini API key, or sign in with an Elefant account.",
    );
  });

  it("matches the approved Pro paragraph", () => {
    const pro = section("## Free BYOK and Elefant Pro").split(/\n\s*\n/);
    expect(pro).toContain(
      "Sign in to Elefant from Settings to use the Pro features.",
    );
  });

  it("keeps the Free BYOK | Elefant Pro table header row", () => {
    expect(section("## Free BYOK and Elefant Pro")).toContain(
      "| Feature | Free BYOK | Elefant Pro |",
    );
  });
});
