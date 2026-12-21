// @vitest-environment node
// ABOUTME: Pins patched lockfile version floors for unshipped @google/adk transitive peers.
// ABOUTME: Ensures pnpm.overrides lifts vulnerable versions without bumping @google/adk itself.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

const PEER_FLOORS = [
  ["cross-spawn", "7.1.0"],
  ["protobufjs", "7.5.5"],
  ["proxy-addr", "2.0.8"],
  ["tar", "7.5.19"],
  ["@mikro-orm/core", "6.6.10"],
] as const;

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

function lockedVersionsFor(lockfile: string, pkgName: string): string[] {
  const versions = new Set<string>();

  for (const sectionName of ["packages", "snapshots"] as const) {
    const section = extractSection(lockfile, sectionName);
    for (const line of section.split(/\r?\n/)) {
      const entryMatch = /^  (.+?):(?:\s*\{\})?\s*$/.exec(line);
      if (entryMatch?.[1]) {
        const parsed = parseEntryKey(entryMatch[1]);
        if (parsed && parsed[0] === pkgName) {
          versions.add(parsed[1]);
        }
      }
      if (sectionName === "snapshots") {
        const depMatch = /^      ['"]?([^'":\s]+)['"]?:\s*([^\s(]+)/.exec(line);
        if (depMatch?.[1] === pkgName && depMatch[2]) {
          versions.add(depMatch[2].replace(/^['"]|['"]$/g, ""));
        }
      }
    }
  }

  return [...versions];
}

describe("@google/adk peer lockfile floors", () => {
  const lockfile = readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8");
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    pnpm?: { overrides?: Record<string, string> };
  };

  it.each(PEER_FLOORS)(
    "locks %s at or above %s in pnpm-lock.yaml",
    (pkgName, floor) => {
      const versions = lockedVersionsFor(lockfile, pkgName);
      expect(versions.length, `expected ${pkgName} in pnpm-lock.yaml`).toBeGreaterThan(0);
      for (const version of versions) {
        expect(
          compareSemver(version, floor),
          `${pkgName}@${version} is below patched floor ${floor}`,
        ).toBeGreaterThanOrEqual(0);
      }
    },
  );

  it("keeps @google/adk pinned to 0.4.x and declares pnpm overrides for all five peers", () => {
    expect(pkg.dependencies?.["@google/adk"]).toBe("^0.4.0");
    const overrides = pkg.pnpm?.overrides ?? {};
    for (const [pkgName, floor] of PEER_FLOORS) {
      const spec = overrides[pkgName];
      expect(spec, `missing pnpm.overrides entry for ${pkgName}`).toBeDefined();
      const version = spec!.replace(/^[>=^~]+/, "");
      expect(
        compareSemver(version, floor),
        `pnpm.overrides["${pkgName}"] (${spec}) is below patched floor ${floor}`,
      ).toBeGreaterThanOrEqual(0);
    }
  });
});
