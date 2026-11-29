// ABOUTME: Pins the Playwright CI job against the real workflow.
// ABOUTME: Verifies server reuse follows CI in the real Playwright config.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const workflow = readFileSync(resolve(process.cwd(), ".github/workflows/test.yml"), "utf8");
const job = (name: string) =>
  workflow.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  \\w+:|$(?![\\s\\S]))`, "m"))?.[1];

describe("e2e CI", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("installs Chromium and runs the suite after the same setup as unit tests", () => {
    const e2e = job("e2e");
    const unit = job("test");
    expect(e2e).toBeDefined();
    expect(unit).toBeDefined();
    expect(e2e).toContain("runs-on: ubuntu-latest");
    const setup = (text: string) => text.slice(text.indexOf("    steps:"), text.indexOf("      - run:"));
    expect(setup(e2e!)).toBe(setup(unit!));
    const commands = [...e2e!.matchAll(/^      - run: (.+)$/gm)].map((match) => match[1]);
    expect(commands).toEqual([
      "pnpm install --frozen-lockfile",
      "pnpm exec playwright install --with-deps chromium",
      "pnpm test:e2e",
    ]);
  });

  it.each([
    [undefined, true],
    ["true", false],
    ["1", false],
  ] as const)("sets server reuse with CI=%s to %s", async (ci, reuse) => {
    vi.stubEnv("CI", ci);
    vi.resetModules();
    const { default: config } = await import("../playwright.config");
    expect(config.webServer).toMatchObject({ reuseExistingServer: reuse });
  });
});
