// ABOUTME: Tests the open-source front door: README Teams, Outlook and Versions sections, and SECURITY.md (#123).
// ABOUTME: Reads README.md and SECURITY.md as text from the repo root.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const readme = read("README.md");

/** A section from its heading up to the next ## or ### heading. */
const section = (heading: string) => {
  const start = readme.indexOf(`${heading}\n`);
  if (start < 0) return "";
  const rest = readme.slice(start + heading.length);
  const end = rest.search(/\n#{2,3} /);
  return heading + (end < 0 ? rest : rest.slice(0, end));
};

describe("README front door (#123)", () => {
  it("keeps README as the single canonical install guide", () => {
    expect(section("## User installation")).not.toBe("");
    expect(read("agent_docs/2026-03-05-user-install-guide.md").split("\n")[0]).toBe(
      "> **Superseded:** [README.md — User installation](../README.md#user-installation) is the single canonical install guide. This document is retained for historical context only; its installation steps and URLs may be obsolete. Follow the README for current installation instructions.",
    );
  });

  it("has a Teams section that names pnpm teams:package", () => {
    expect(section("### Microsoft Teams")).toContain("`pnpm teams:package`");
  });

  it("ends the Teams section with the earlier-package removal note exactly once", () => {
    const note = "Already added the Elefant tab from an earlier package? Remove it first (Apps → Manage your apps), then upload the new package as above.";
    const teams = section("### Microsoft Teams");
    expect(teams.trim().split(/\n\s*\n/).at(-1)).toBe(note);
    expect(readme.split(note)).toHaveLength(2);
  });

  it("sends Outlook users to aka.ms/olksideload", () => {
    expect(section("### Outlook")).toContain("https://aka.ms/olksideload");
  });

  it("has no Get Add-ins step in the Outlook section", () => {
    expect(section("### Outlook")).not.toContain("Get Add-ins");
  });

  it("has a Versions section that says where the version is shown", () => {
    expect(section("## Versions")).toContain("bottom of the task pane");
  });

  it("links no manifest.xml URL inside User installation", () => {
    const install = readme.slice(readme.indexOf("## User installation"), readme.indexOf("## Privacy"));
    expect(install).not.toMatch(/https:\/\/[^)\s]+\/manifest\.xml/);
  });
});

describe("SECURITY.md (#123)", () => {
  it("exists and names the private reporting address", () => {
    expect(existsSync(resolve(process.cwd(), "SECURITY.md")) ? read("SECURITY.md") : "").toContain("dpo@elefant.legal");
  });
});
