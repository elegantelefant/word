// ABOUTME: Resolves complete Word quotes without exceeding the search string limit.
// ABOUTME: Supports multi-paragraph anchors, smart quotes/NBSP fallbacks, and batched O(1) sync verification.

interface CompareLocationResult {
  value: string;
}

export interface QuoteRange {
  text: string;
  load(properties: string): void;
  expandTo(other: QuoteRange): QuoteRange;
  compareLocationWith?(other: QuoteRange): CompareLocationResult;
  select(): void;
  insertComment(text: string): unknown;
  insertText(text: string, location: string): unknown;
}

export interface QuoteContext {
  document: { body: { search(text: string, options: { matchCase: boolean }): { items: QuoteRange[]; load(properties: string): void } } };
  sync(): Promise<unknown>;
}

const MAX_SEARCH_LENGTH = 255;
const MAX_ANCHOR_MATCHES = 12;
const MAX_CANDIDATE_PAIRS = 64;
const REVERSED_LOCATIONS = new Set(["After", "AdjacentAfter", "Unrelated"]);

function normalize(text: string): string {
  return text.replace(/[\s\u00a0]+/g, " ").trim();
}

function normalizeForCompare(text: string): string {
  return normalize(text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
}

function toCurlyQuotes(text: string): string {
  return text
    .replace(/(^|[\s([{])"/g, "$1\u201C")
    .replace(/"/g, "\u201D")
    .replace(/(^|[\s([{])'/g, "$1\u2018")
    .replace(/'/g, "\u2019");
}

function toStraightQuotes(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"');
}

function toNbsp(text: string): string {
  return text.replace(/ /g, "\u00a0");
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
    if (length + size > MAX_SEARCH_LENGTH) break;
    kept.push(char);
    length += size;
  }
  if (fromEnd) kept.reverse();
  return escape(kept.join("").trim());
}

function supportsExpandTo(): boolean {
  return typeof Office !== "undefined" && !!Office.context?.requirements?.isSetSupported("WordApi", "1.3");
}

async function searchDirect(ctx: QuoteContext, query: string, matchCase: boolean): Promise<QuoteRange | null> {
  const escaped = escape(query);
  if (!escaped || escaped.length > MAX_SEARCH_LENGTH) return null;
  const results = ctx.document.body.search(escaped, { matchCase });
  results.load("items");
  await ctx.sync();
  return results.items[0] ?? null;
}

async function verifyAnchoredCandidates(
  ctx: QuoteContext,
  starts: QuoteRange[],
  ends: QuoteRange[],
  expectedNormalized: string,
  matchCase: boolean,
): Promise<QuoteRange | null> {
  const limitedStarts = starts.slice(0, MAX_ANCHOR_MATCHES);
  const limitedEnds = ends.slice(0, MAX_ANCHOR_MATCHES);

  const pairs: Array<[QuoteRange, QuoteRange]> = [];
  // Prioritize near-diagonal index pairs (start[i], end[i]) first so repeated prefixes/suffixes
  // don't crowd out the true matching occurrence when bounding total candidate pairs.
  const maxSpan = Math.max(limitedStarts.length, limitedEnds.length);
  for (let delta = 0; delta < maxSpan && pairs.length < MAX_CANDIDATE_PAIRS; delta++) {
    for (let i = 0; i < limitedStarts.length && pairs.length < MAX_CANDIDATE_PAIRS; i++) {
      const targets = delta === 0 ? [i] : [i + delta, i - delta];
      for (const j of targets) {
        if (j < 0 || j >= limitedEnds.length) continue;
        pairs.push([limitedStarts[i]!, limitedEnds[j]!]);
        if (pairs.length >= MAX_CANDIDATE_PAIRS) break;
      }
    }
  }
  if (pairs.length === 0) return null;

  let orderedPairs = pairs;
  if (typeof limitedStarts[0]?.compareLocationWith === "function") {
    const comparisons = pairs.map(([start, end]) => ({
      start,
      end,
      location: start.compareLocationWith!(end),
    }));
    await ctx.sync();
    orderedPairs = comparisons
      .filter(({ location }) => !REVERSED_LOCATIONS.has(location.value))
      .map(({ start, end }) => [start, end]);
    if (orderedPairs.length === 0) return null;
  }

  const candidates = orderedPairs.map(([start, end]) => {
    const candidate = start.expandTo(end);
    candidate.load("text");
    return candidate;
  });
  await ctx.sync();

  const target = matchCase ? expectedNormalized : expectedNormalized.toLowerCase();
  for (const candidate of candidates) {
    const actual = normalizeForCompare(candidate.text);
    if ((matchCase ? actual : actual.toLowerCase()) === target) {
      return candidate;
    }
  }
  return null;
}

async function searchAnchored(
  ctx: QuoteContext,
  startSource: string,
  endSource: string,
  expectedNormalized: string,
  matchCase: boolean,
): Promise<QuoteRange | null> {
  const startQuery = endpoint(startSource, false);
  const endQuery = endpoint(endSource, true);
  if (!startQuery || !endQuery) return null;

  const starts = ctx.document.body.search(startQuery, { matchCase });
  starts.load("items");
  const ends = ctx.document.body.search(endQuery, { matchCase });
  ends.load("items");
  await ctx.sync();

  if (!starts.items.length || !ends.items.length) return null;
  return verifyAnchoredCandidates(ctx, starts.items, ends.items, expectedNormalized, matchCase);
}

function buildFallbackTransforms(sample: string): Array<(s: string) => string> {
  const transforms: Array<(s: string) => string> = [];
  const seen = new Set<string>([sample]);

  const candidates: Array<(s: string) => string> = [
    toCurlyQuotes,
    toStraightQuotes,
    toNbsp,
    (s) => toNbsp(toCurlyQuotes(s)),
    (s) => toNbsp(toStraightQuotes(s)),
  ];

  for (const fn of candidates) {
    const transformed = fn(sample);
    if (!seen.has(transformed)) {
      seen.add(transformed);
      transforms.push(fn);
    }
  }
  return transforms;
}

function extractBoundaryTokens(firstParagraph: string, lastParagraph: string): [string, string] | null {
  const firstTokens = firstParagraph.split(/[\s\u00a0"'‘’“”]+/).filter(Boolean);
  const lastTokens = lastParagraph.split(/[\s\u00a0"'‘’“”]+/).filter(Boolean);
  const head = firstTokens[0];
  const tail = lastTokens[lastTokens.length - 1];
  if (!head || !tail) return null;
  if (head === firstParagraph && tail === lastParagraph) return null;
  return [head, tail];
}

export async function findQuote(ctx: QuoteContext, text: string): Promise<QuoteRange | null> {
  const quote = normalize(text);
  if (!quote) return null;

  const expected = normalizeForCompare(quote);
  const paragraphs = text.split(/[\r\n]+/).map(normalize).filter(Boolean);
  const multiParagraph = paragraphs.length > 1;
  const long = escape(quote).length > MAX_SEARCH_LENGTH;
  const canExpand = supportsExpandTo();

  // Never return a prefix as if it were the complete quote.
  if (long && !canExpand) return null;

  const firstParagraph = paragraphs[0] ?? quote;
  const lastParagraph = paragraphs[paragraphs.length - 1] ?? quote;
  const startSource = multiParagraph ? firstParagraph : quote;
  const endSource = multiParagraph ? lastParagraph : quote;

  // Pass 1: primary normalized search (exact case, then case-insensitive).
  for (const matchCase of [true, false]) {
    if (!long) {
      const direct = await searchDirect(ctx, quote, matchCase);
      if (direct) return direct;
      if (multiParagraph && canExpand) {
        const anchored = await searchAnchored(ctx, firstParagraph, lastParagraph, expected, matchCase);
        if (anchored) return anchored;
      }
    } else {
      const anchored = await searchAnchored(ctx, startSource, endSource, expected, matchCase);
      if (anchored) return anchored;
    }
  }

  // Pass 2: smart/curly quote and NBSP fallback searches.
  const fallbacks = buildFallbackTransforms(quote);
  for (const transform of fallbacks) {
    if (!long) {
      const direct = await searchDirect(ctx, transform(quote), false);
      if (direct) return direct;
      if (multiParagraph && canExpand) {
        const anchored = await searchAnchored(ctx, transform(firstParagraph), transform(lastParagraph), expected, false);
        if (anchored) return anchored;
      }
    } else {
      const anchored = await searchAnchored(ctx, transform(startSource), transform(endSource), expected, false);
      if (anchored) return anchored;
    }
  }

  // Pass 3: mixed NBSP / smart-quote interior fallback using boundary token anchors.
  if (canExpand) {
    const tokens = extractBoundaryTokens(firstParagraph, lastParagraph);
    if (tokens) {
      const anchored = await searchAnchored(ctx, tokens[0], tokens[1], expected, false);
      if (anchored) return anchored;
    }
  }

  return null;
}
