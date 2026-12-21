// @vitest-environment node
// ABOUTME: Pins pnpm-lock.yaml floors for orval (>= 8.21.0) and vitest (>= 4.1.0).
// ABOUTME: Prevents reintroducing the critical code-injection advisories fixed in those releases.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const lockfilePath = resolve(import.meta.dirname, "..", "pnpm-lock.yaml");

interface LockedPackage {
  section: "importers" | "packages" | "snapshots";
  name: string;
  version: string;
}

function parseSemver(raw: string): [number, number, number, string] {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?/.exec(raw.trim());
  if (!match) throw new Error(`Invalid semver version: ${raw}`);
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ""];
}

function isAtLeast(version: string, floor: string): boolean {
  const [majA, minA, patA, preA] = parseSemver(version);
  const [majB, minB, patB, preB] = parseSemver(floor);
  if (majA !== majB) return majA > majB;
  if (minA !== minB) return minA > minB;
  if (patA !== patB) return patA > patB;
  if (preA === preB) return true;
  if (!preA) return true;
  if (!preB) return false;
  return preA >= preB;
}

function unquote(value: string): string {
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    return value.slice(1, -1);
  }
  return value;
}

function parseLockfilePackages(content: string): LockedPackage[] {
  const entries: LockedPackage[] = [];
  let section: "importers" | "packages" | "snapshots" | null = null;
  let currentImporterPkg: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith("#")) continue;

    if (!rawLine.startsWith(" ")) {
      currentImporterPkg = null;
      if (rawLine === "importers:") section = "importers";
      else if (rawLine === "packages:") section = "packages";
      else if (rawLine === "snapshots:") section = "snapshots";
      else section = null;
      continue;
    }

    if (section === "importers") {
      const pkgMatch = /^      ([^:\s][^:]*):\s*$/.exec(rawLine);
      if (pkgMatch) {
        currentImporterPkg = unquote(pkgMatch[1]!.trim());
        continue;
      }
      const verMatch = /^        version:\s*(.+)$/.exec(rawLine);
      if (verMatch && currentImporterPkg) {
        const version = unquote(verMatch[1]!.trim()).split("(")[0]!;
        entries.push({ section, name: currentImporterPkg, version });
        continue;
      }
      if (!rawLine.startsWith("        ")) {
        currentImporterPkg = null;
      }
      continue;
    }

    if (section === "packages" || section === "snapshots") {
      const keyMatch = /^  (.+):\s*$/.exec(rawLine);
      if (!keyMatch || rawLine.startsWith("   ")) continue;
      const key = unquote(keyMatch[1]!.trim());
      const base = key.split("(")[0]!;
      const at = base.lastIndexOf("@");
      if (at <= 0) continue;
      const name = base.slice(0, at);
      const version = base.slice(at + 1);
      entries.push({ section, name, version });
    }
  }

  return entries;
}

describe("pnpm-lock.yaml dev-tool security floors", () => {
  const entries = parseLockfilePackages(readFileSync(lockfilePath, "utf8"));

  it("locks orval and scoped orval packages to at least 8.21.0", () => {
    const orvalEntries = entries.filter(
      (entry) => entry.name === "orval" || entry.name.startsWith("@orval/"),
    );
    expect(orvalEntries.some((entry) => entry.section === "packages" && entry.name === "orval")).toBe(true);

    const belowFloor = orvalEntries
      .filter((entry) => !isAtLeast(entry.version, "8.21.0"))
      .map((entry) => `${entry.section}: ${entry.name}@${entry.version}`);
    expect(belowFloor).toEqual([]);
  });

  it("locks vitest and scoped vitest packages to at least 4.1.0", () => {
    const vitestEntries = entries.filter(
      (entry) => entry.name === "vitest" || entry.name.startsWith("@vitest/"),
    );
    expect(vitestEntries.some((entry) => entry.section === "packages" && entry.name === "vitest")).toBe(true);
    expect(vitestEntries.some((entry) => entry.section === "packages" && entry.name === "@vitest/coverage-v8")).toBe(true);

    const belowFloor = vitestEntries
      .filter((entry) => !isAtLeast(entry.version, "4.1.0"))
      .map((entry) => `${entry.section}: ${entry.name}@${entry.version}`);
    expect(belowFloor).toEqual([]);
  });
});
