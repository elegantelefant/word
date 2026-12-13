// ABOUTME: Resolves complete Word quotes without exceeding the search string limit.
// ABOUTME: Long quotes use WordApi 1.3 expandTo and verify the entire candidate text.

interface QuoteRange {
  text: string;
  load(properties: string): void;
  expandTo(other: QuoteRange): QuoteRange;
  select(): void;
  insertComment(text: string): unknown;
  insertText(text: string, location: string): unknown;
}

interface QuoteContext {
  document: { body: { search(text: string, options: { matchCase: boolean }): { items: QuoteRange[]; load(properties: string): void } } };
  sync(): Promise<unknown>;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function escape(text: string): string {
  return text.replace(/\^/g, "^^");
}

/** A whole-character endpoint whose escaped search string fits in 255 UTF-16 units. */
function endpoint(text: string, fromEnd = false): string {
  const chars = Array.from(text);
  if (fromEnd) chars.reverse();
  const kept: string[] = [];
  let length = 0;
  for (const char of chars) {
    const size = escape(char).length;
    if (length + size > 255) break;
    kept.push(char);
    length += size;
  }
  if (fromEnd) kept.reverse();
  return escape(kept.join("").trim());
}

export async function findQuote(ctx: QuoteContext, text: string): Promise<QuoteRange | null> {
  const quote = normalize(text);
  if (!quote) return null;
  const long = escape(quote).length > 255;
  // Never return a prefix as if it were the complete quote.
  if (long && (typeof Office === "undefined" || !Office.context?.requirements?.isSetSupported("WordApi", "1.3"))) return null;

  for (const matchCase of [true, false]) {
    const starts = ctx.document.body.search(endpoint(quote), { matchCase });
    starts.load("items");
    const ends = long ? ctx.document.body.search(endpoint(quote, true), { matchCase }) : null;
    ends?.load("items");
    await ctx.sync();
    if (!long && starts.items.length) return starts.items[0]!;
    if (!ends) continue;
    for (const start of starts.items) {
      for (const end of ends.items) {
        const candidate = start.expandTo(end);
        candidate.load("text");
        await ctx.sync();
        const actual = normalize(candidate.text);
        if (matchCase ? actual === quote : actual.toLowerCase() === quote.toLowerCase()) return candidate;
      }
    }
  }
  return null;
}
