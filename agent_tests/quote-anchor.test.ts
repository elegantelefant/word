// ABOUTME: Tests for findQuote hardening (P0-8): multi-paragraph anchoring, smart quotes/NBSP fallbacks, and O(1) batched sync.
// ABOUTME: Simulates Word's paragraph-bounded body.search and compareLocationWith behavior.

import { describe, it, expect, vi, afterEach } from "vitest";
import { findQuote, type QuoteContext, type QuoteRange } from "@/lib/quote-anchor";

afterEach(() => vi.unstubAllGlobals());

/**
 * Fake Word context whose body.search obeys Word's real constraint:
 * search NEVER matches across paragraph breaks (\r or \n).
 */
function createWordContext(
  documentText: string,
  {
    wordApiVersion = 1.5,
    withCompareLocation = true,
  }: { wordApiVersion?: number; withCompareLocation?: boolean } = {},
) {
  const sync = vi.fn(async () => {});
  const searchCalls: Array<[string, { matchCase: boolean }]> = [];
  let expandCalls = 0;

  vi.stubGlobal("Office", {
    context: {
      requirements: {
        isSetSupported: (set: string, version: string) => set === "WordApi" && Number(version) <= wordApiVersion,
      },
    },
  });

  function makeRange(start: number, end: number): QuoteRange & { start: number; end: number } {
    const r: QuoteRange & { start: number; end: number } = {
      start,
      end,
      text: documentText.slice(start, end),
      load: vi.fn(),
      expandTo: (other: QuoteRange) => {
        expandCalls++;
        const o = other as QuoteRange & { start: number; end: number };
        return makeRange(Math.min(start, o.start), Math.max(end, o.end));
      },
      select: vi.fn(),
      insertComment: vi.fn(),
      insertText: vi.fn(),
    };
    if (withCompareLocation) {
      r.compareLocationWith = (other: QuoteRange) => {
        const o = other as QuoteRange & { start: number; end: number };
        const value = start > o.end
          ? "After"
          : start === o.end
            ? "AdjacentAfter"
            : end < o.start
              ? "Before"
              : end === o.start
                ? "AdjacentBefore"
                : start === o.start && end === o.end
                  ? "Equal"
                  : "Contains";
        return { value };
      };
    }
    return r;
  }

  // Word's body.search only finds matches strictly inside a single paragraph (no \r or \n in the match).
  const paragraphs: Array<{ text: string; offset: number }> = [];
  let offset = 0;
  for (const part of documentText.split(/(\r\n|\r|\n)/)) {
    if (!/^(\r\n|\r|\n)$/.test(part)) {
      paragraphs.push({ text: part, offset });
    }
    offset += part.length;
  }

  const search = vi.fn((query: string, options: { matchCase: boolean }) => {
    searchCalls.push([query, options]);
    const literal = query.replace(/\^\^/g, "^");
    const items: QuoteRange[] = [];
    for (const para of paragraphs) {
      const haystack = options.matchCase ? para.text : para.text.toLowerCase();
      const needle = options.matchCase ? literal : literal.toLowerCase();
      if (!needle) continue;
      for (let idx = haystack.indexOf(needle); idx >= 0; idx = haystack.indexOf(needle, idx + 1)) {
        items.push(makeRange(para.offset + idx, para.offset + idx + literal.length));
      }
    }
    return { items, load: vi.fn() };
  });

  const ctx: QuoteContext = {
    document: { body: { search } },
    sync,
  };

  return { ctx, sync, search, searchCalls, getExpandCalls: () => expandCalls };
}

describe("findQuote — P0-8 hardening", () => {
  it("anchors multi-paragraph quotes cleanly across Word paragraph breaks", async () => {
    const doc = "Header.\rClause 4.1 The Supplier shall indemnify the Customer.\rClause 4.2 Liability shall not exceed fees paid.\rFooter.";
    const { ctx, searchCalls } = createWordContext(doc);

    const quote = "Clause 4.1 The Supplier shall indemnify the Customer.\nClause 4.2 Liability shall not exceed fees paid.";
    const range = await findQuote(ctx, quote);

    expect(range).not.toBeNull();
    expect(range!.text).toBe("Clause 4.1 The Supplier shall indemnify the Customer.\rClause 4.2 Liability shall not exceed fees paid.");
    // Both start and end anchors stay within single paragraphs (no embedded newlines)
    expect(searchCalls.every(([q]) => !/[\r\n]/.test(q))).toBe(true);
  });

  it("anchors long multi-paragraph quotes (>255 chars) using first and last paragraph endpoints", async () => {
    const p1 = "Section 1. " + "alpha ".repeat(30) + "end1.";
    const p2 = "Section 2. " + "beta ".repeat(30) + "end2.";
    const doc = `Intro.\r${p1}\r${p2}\rOutro.`;
    const { ctx, searchCalls } = createWordContext(doc);

    const range = await findQuote(ctx, `${p1}\n${p2}`);
    expect(range).not.toBeNull();
    expect(range!.text).toBe(`${p1}\r${p2}`);
    expect(searchCalls.every(([q]) => q.length <= 255)).toBe(true);
  });

  it("matches straight LLM quotes against smart/curly quotes in the Word document", async () => {
    const doc = "The \u201CCompany\u201D shall honour the Customer\u2019s written instructions.";
    const { ctx } = createWordContext(doc);

    const range = await findQuote(ctx, 'The "Company" shall honour the Customer\'s written instructions.');
    expect(range).not.toBeNull();
    expect(range!.text).toBe(doc);
  });

  it("matches curly quotes in the query against straight quotes in the Word document", async () => {
    const doc = 'The "Company" shall honour the Customer\'s written instructions.';
    const { ctx } = createWordContext(doc);

    const range = await findQuote(ctx, "The \u201CCompany\u201D shall honour the Customer\u2019s written instructions.");
    expect(range).not.toBeNull();
    expect(range!.text).toBe(doc);
  });

  it("matches regular spaces in the query against NBSP characters in the Word document", async () => {
    const doc = "Pursuant to Section\u00a03.1 of the Agreement, notice is required.";
    const { ctx } = createWordContext(doc);

    const range = await findQuote(ctx, "Pursuant to Section 3.1 of the Agreement, notice is required.");
    expect(range).not.toBeNull();
    expect(range!.text).toBe(doc);
  });

  it("matches a short NBSP phrase even without WordApi 1.3", async () => {
    const doc = "See Section\u00a03.1 above.";
    const { ctx } = createWordContext(doc, { wordApiVersion: 1.1 });

    const range = await findQuote(ctx, "Section 3.1");
    expect(range).not.toBeNull();
    expect(range!.text).toBe("Section\u00a03.1");
  });

  it("matches mixed smart quotes and NBSP in the same clause", async () => {
    const doc = "Pursuant to Section\u00a03.1, the \u201CSupplier\u201D shall pay liquidated damages.";
    const { ctx } = createWordContext(doc);

    const range = await findQuote(ctx, 'Pursuant to Section 3.1, the "Supplier" shall pay liquidated damages.');
    expect(range).not.toBeNull();
    expect(range!.text).toBe(doc);
  });

  it("eliminates O(N*M) ctx.sync() inside nested loops and filters reversed pairs", async () => {
    const startToken = "Shared opening prefix " + "x".repeat(240);
    const endToken = "y".repeat(240) + " shared closing suffix";
    const decoy = `${startToken} DECOY ${endToken}`;
    const target = `${startToken} ACTUAL_TARGET ${endToken}`;
    // 8 decoys before the target, so 9 starts × 9 ends = 81 pairs!
    const doc = [...Array.from({ length: 8 }, () => decoy), target].join(" | ");
    const { ctx, sync, getExpandCalls } = createWordContext(doc, { withCompareLocation: true });

    const range = await findQuote(ctx, target);
    expect(range).not.toBeNull();
    expect(range!.text).toBe(target);

    // Must be O(1) syncs (1 for search + 1 for compareLocationWith + 1 for batched load("text") = 3),
    // NEVER 81 sequential syncs!
    expect(sync.mock.calls.length).toBeLessThanOrEqual(4);
    // Reversed pairs (start after end) should be filtered out before expandTo
    expect(getExpandCalls()).toBeLessThan(64);
  });

  it("batches candidate text loading in a single ctx.sync() even without compareLocationWith", async () => {
    const startToken = "Repeated prefix " + "a".repeat(240);
    const endToken = "b".repeat(240) + " repeated suffix";
    const decoy = `${startToken} WRONG ${endToken}`;
    const target = `${startToken} RIGHT ${endToken}`;
    const doc = `${decoy} | ${decoy} | ${decoy} | ${decoy} | ${target}`;
    const { ctx, sync } = createWordContext(doc, { withCompareLocation: false });

    const range = await findQuote(ctx, target);
    expect(range).not.toBeNull();
    expect(range!.text).toBe(target);
    // 1 sync for start+end search + 1 batched sync for all candidate loads = 2 syncs total!
    expect(sync.mock.calls.length).toBe(2);
  });
});
