// ABOUTME: Checks the committed marketplace copy against production manifests and listing limits.
// ABOUTME: Exercises boundary lengths, prohibited claims and credential-free reviewer instructions.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type Listing = {
  name: string;
  summary: string;
  description: string;
  reviewerNotes: string;
};

function copyErrors(listing: Listing): string[] {
  const errors: string[] = [];
  if (listing.name.length > 50) errors.push("name exceeds 50 characters");
  if (listing.summary.length > 100) errors.push("summary exceeds 100 characters");
  for (const field of ["name", "summary", "description", "reviewerNotes"] as const) {
    if (!listing[field].trim()) errors.push(`${field} is empty`);
    if (/\bfree\b/i.test(listing[field]) || /verified|certified|compliant/i.test(listing[field])) {
      errors.push(`${field} contains a prohibited claim`);
    }
  }
  for (const prerequisite of ["Gemini API key", "Elefant account", "paid Elefant Pro plan"]) {
    if (!listing.description.includes(prerequisite)) errors.push(`missing ${prerequisite}`);
  }
  const lines = listing.reviewerNotes.split("\n");
  if (lines.length !== 5 || !lines.slice(0, 4).every((line, index) => line.startsWith(`${index + 1}. `))) {
    errors.push("reviewer notes must have four numbered steps and a closing prerequisite note");
  }
  if (/AIza[\w-]+|\bpassword\b|(?:API key|account)\s*[:=]\s*\S+/i.test(listing.reviewerNotes)) {
    errors.push("reviewer notes contain credentials");
  }
  return errors;
}

function readListings(): Record<"word" | "outlook", Listing> {
  return JSON.parse(readFileSync(resolve("docs/marketplace/listing.json"), "utf8"));
}

describe("marketplace listing", () => {
  for (const [host, manifest] of [
    ["word", "manifest.prod.xml"],
    ["outlook", "manifest.outlook.prod.xml"],
  ] as const) {
    it(`${host} name matches its production manifest`, () => {
      const xml = readFileSync(resolve(manifest), "utf8");
      const displayName = xml.match(/<DisplayName\s+DefaultValue="([^"]+)"\s*\/>/)?.[1];
      expect(displayName).toBeTruthy();
      expect(readListings()[host].name).toBe(displayName);
    });

    it(`${host} copy meets listing limits and reviewer requirements`, () => {
      expect(copyErrors(readListings()[host])).toEqual([]);
    });
  }

  it("accepts a 50-character name and rejects a 51-character name", () => {
    const listing = readListings().word;
    expect(copyErrors({ ...listing, name: "a".repeat(50) })).toEqual([]);
    expect(copyErrors({ ...listing, name: "a".repeat(51) })).toContain("name exceeds 50 characters");
  });

  it("accepts a 100-character summary and rejects a 101-character summary", () => {
    const listing = readListings().word;
    expect(copyErrors({ ...listing, summary: "a".repeat(100) })).toEqual([]);
    expect(copyErrors({ ...listing, summary: "a".repeat(101) })).toContain("summary exceeds 100 characters");
  });

  it("rejects FREE and unapproved assurance claims in every field", () => {
    const listing = readListings().word;
    for (const field of ["name", "summary", "description", "reviewerNotes"] as const) {
      for (const claim of ["FREE", "verified", "certified", "compliant"]) {
        expect(copyErrors({ ...listing, [field]: `${listing[field]} ${claim}` }))
          .toContain(`${field} contains a prohibited claim`);
      }
    }
  });

  it("requires each account and billing prerequisite in the description", () => {
    const listing = readListings().word;
    for (const prerequisite of ["Gemini API key", "Elefant account", "paid Elefant Pro plan"]) {
      expect(copyErrors({ ...listing, description: listing.description.replaceAll(prerequisite, "") }))
        .toContain(`missing ${prerequisite}`);
    }
  });

  it("requires numbered reviewer steps without embedded credentials", () => {
    const listing = readListings().word;
    expect(copyErrors({ ...listing, reviewerNotes: listing.reviewerNotes.replace("2. ", "3. ") }))
      .toContain("reviewer notes must have four numbered steps and a closing prerequisite note");
    for (const credential of ["AIzaExampleOnlyNotARealKey", "password: example", "API key: example", "account: example"]) {
      expect(copyErrors({ ...listing, reviewerNotes: `${listing.reviewerNotes}\n${credential}` }))
        .toContain("reviewer notes contain credentials");
    }
  });

  it("omits flag-disabled full analysis and reflects shipped Word capabilities", () => {
    const listings = readListings();
    for (const listing of [listings.word, listings.outlook]) {
      expect(`${listing.summary} ${listing.description}`).not.toMatch(/full analysis/i);
    }
    expect(listings.word.description).toMatch(/citation checking/i);
    expect(listings.word.description).toMatch(/margin comments/i);
    expect(listings.word.description).toMatch(/tracked changes/i);
  });
});
