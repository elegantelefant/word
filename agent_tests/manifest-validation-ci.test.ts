// ABOUTME: Pins Microsoft's validator version and both production manifest checks in CI.
// ABOUTME: Keeps Outlook manifests desktop-only until mobile support is introduced.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(resolve(process.cwd(), name), "utf8");

describe("manifest validation CI", () => {
  it("validates each production manifest once with exactly version 3.0.1", () => {
    const script = JSON.parse(read("package.json")).scripts["validate:manifests"];
    expect(script).toBe(
      "pnpm dlx office-addin-manifest@3.0.1 validate manifest.prod.xml && pnpm dlx office-addin-manifest@3.0.1 validate manifest.outlook.prod.xml",
    );
  });

  it("runs manifest validation after the contract check in the test job", () => {
    const workflow = read(".github/workflows/test.yml");
    const testJob = workflow.match(/^  test:\n([\s\S]*?)(?=^  \w+:|$(?![\s\S]))/m)?.[1];
    expect(testJob).toBeDefined();
    const commands = [...testJob!.matchAll(/^      - run: (.+)$/gm)].map((match) => match[1]);
    expect(commands.filter((command) => command === "pnpm validate:manifests")).toHaveLength(1);
    expect(commands.indexOf("pnpm check:contract")).toBeGreaterThanOrEqual(0);
    expect(commands.indexOf("pnpm validate:manifests")).toBeGreaterThan(
      commands.indexOf("pnpm check:contract"),
    );
    expect(commands.indexOf("pnpm validate:manifests")).toBeLessThan(commands.indexOf("pnpm test"));
  });

  it.each(["manifest.outlook.xml", "manifest.outlook.prod.xml"])(
    "%s contains no MobileFormFactor",
    (file) => {
      const document = new DOMParser().parseFromString(read(file), "application/xml");
      expect(document.getElementsByTagName("parsererror")).toHaveLength(0);
      expect(document.getElementsByTagNameNS("*", "DesktopFormFactor").length).toBeGreaterThan(0);
      expect(document.getElementsByTagNameNS("*", "MobileFormFactor")).toHaveLength(0);
    },
  );
});
