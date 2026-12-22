// @vitest-environment node
// ABOUTME: Pins patched lockfile version floors for dev tooling (orval >= 8.21.0, vitest >= 4.1.0).
// ABOUTME: Also enforces that @google/adk stays absent from package.json and pnpm-lock.yaml.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

type Semver = { major: number; minor: number; patch: number; prerelease: string | null };

function parseSemver(raw: string): Semver {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid semver version: ${raw}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return 1;
  if (right.prerelease === null) return -1;
  return left.prerelease.localeCompare(right.prerelease);
}

function extractSection(lockfile: string, section: string): string {
  const startMatch = new RegExp(`^${section}:\\r?\\n`, "m").exec(lockfile);
  if (!startMatch) {
    throw new Error(`Missing "${section}:" section in pnpm-lock.yaml`);
  }
  const rest = lockfile.slice(startMatch.index + startMatch[0].length);
  const nextTopLevel = /^[a-zA-Z0-9_-]+:/m.exec(rest);
  return nextTopLevel ? rest.slice(0, nextTopLevel.index) : rest;
}

function parseEntryKey(rawKey: string): [name: string, version: string] | null {
  const unquoted = rawKey.replace(/^['"]|['"]$/g, "");
  const withoutPeers = unquoted.split("(")[0] ?? unquoted;
  const atIndex = withoutPeers.lastIndexOf("@");
  if (atIndex <= 0) return null;
  return [withoutPeers.slice(0, atIndex), withoutPeers.slice(atIndex + 1)];
}

function lockedMatching(lockfile: string, matcher: (name: string) => boolean): Array<[name: string, version: string]> {
  const seen = new Map<string, [string, string]>();

  for (const sectionName of ["packages", "snapshots"] as const) {
    const section = extractSection(lockfile, sectionName);
    for (const line of section.split(/\r?\n/)) {
      const entryMatch = /^  (.+?):(?:\s*\{\})?\s*$/.exec(line);
      if (entryMatch?.[1]) {
        const parsed = parseEntryKey(entryMatch[1]);
        if (parsed && matcher(parsed[0])) {
          seen.set(`${parsed[0]}@${parsed[1]}`, parsed);
        }
      }
      if (sectionName === "snapshots") {
        const depMatch = /^      ['"]?([^'":\s]+)['"]?:\s*([^\s(]+)/.exec(line);
        if (depMatch?.[1] && depMatch[2] && matcher(depMatch[1])) {
          const version = depMatch[2].replace(/^['"]|['"]$/g, "");
          if (/^\d+\.\d+\.\d+/.test(version)) {
            seen.set(`${depMatch[1]}@${version}`, [depMatch[1], version]);
          }
        }
      }
    }
  }

  return [...seen.values()];
}

describe("dev-tool lockfile floors and @google/adk removal", () => {
  const lockfile = readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8");
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };

  it("locks orval and scoped @orval/* packages to at least 8.21.0", () => {
    const spec = pkg.devDependencies?.orval;
    expect(spec, "missing devDependencies.orval").toBeDefined();
    expect(compareSemver(spec!.replace(/^[>=^~]+/, ""), "8.21.0")).toBeGreaterThanOrEqual(0);

    const entries = lockedMatching(lockfile, (name) => name === "orval" || name.startsWith("@orval/"));
    expect(entries.some(([name]) => name === "orval"), "expected orval in pnpm-lock.yaml").toBe(true);
    for (const [name, version] of entries) {
      expect(
        compareSemver(version, "8.21.0"),
        `${name}@${version} is below patched floor 8.21.0`,
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it("locks vitest and scoped @vitest/* packages to at least 4.1.0", () => {
    for (const dep of ["vitest", "@vitest/coverage-v8"] as const) {
      const spec = pkg.devDependencies?.[dep];
      expect(spec, `missing devDependencies.${dep}`).toBeDefined();
      expect(compareSemver(spec!.replace(/^[>=^~]+/, ""), "4.1.0")).toBeGreaterThanOrEqual(0);
    }

    const entries = lockedMatching(lockfile, (name) => name === "vitest" || name.startsWith("@vitest/"));
    expect(entries.some(([name]) => name === "vitest"), "expected vitest in pnpm-lock.yaml").toBe(true);
    expect(
      entries.some(([name]) => name === "@vitest/coverage-v8"),
      "expected @vitest/coverage-v8 in pnpm-lock.yaml",
    ).toBe(true);
    for (const [name, version] of entries) {
      expect(
        compareSemver(version, "4.1.0"),
        `${name}@${version} is below patched floor 4.1.0`,
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps @google/adk absent from package.json and pnpm-lock.yaml", () => {
    for (const section of [
      pkg.dependencies,
      pkg.devDependencies,
      pkg.optionalDependencies,
      pkg.peerDependencies,
    ]) {
      expect(section?.["@google/adk"]).toBeUndefined();
    }
    expect(lockedMatching(lockfile, (name) => name === "@google/adk")).toEqual([]);
    expect(lockfile).not.toContain("@google/adk");
  });
});
