// ABOUTME: Tests selectText, insertText, addReviewComment, and applyReviewChange Word helpers.
// ABOUTME: A fake Word host stands in for Office; the office helpers themselves are the real code.

import { describe, it, expect, vi, afterEach } from "vitest";
import { addReviewComment, applyReviewChange, insertText, selectText } from "@/lib/office";

function fakeWord(matches: number) {
  const searched: string[] = [];
  const options: unknown[] = [];
  const selected: number[] = [];
  const items = Array.from({ length: matches }, (_, i) => ({ select: () => selected.push(i) }));
  vi.stubGlobal("Word", {
    run: async (fn: (ctx: unknown) => Promise<unknown>) =>
      fn({
        document: { body: { search: (text: string, opts: unknown) => { searched.push(text); options.push(opts); return { items, load: () => {} }; } } },
        sync: async () => {},
      }),
  });
  return { searched, selected, options };
}

afterEach(() => vi.unstubAllGlobals());

describe("selectText (#106)", () => {
  it.each(["", " \t\n\u00a0"])("never searches or selects an empty citation %j", async (text) => {
    const word = fakeWord(1);
    const run = vi.spyOn(Word, "run");
    await expect(selectText(text)).resolves.toBe(false);
    expect(word.searched).toEqual([]);
    expect(word.selected).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it("retries a case-sensitive miss without matchCase and selects the result", async () => {
    const select = vi.fn();
    const search = vi.fn((_text: string, options: { matchCase: boolean }) => ({
      load: vi.fn(), items: options.matchCase ? [] : [{ select }],
    }));
    const sync = vi.fn(async () => {});
    vi.stubGlobal("Word", { run: async (fn: (ctx: unknown) => Promise<unknown>) => fn({ document: { body: { search } }, sync }) });
    await expect(selectText("SMITH ^p v JONES")).resolves.toBe(true);
    expect(search.mock.calls).toEqual([
      ["SMITH ^^p v JONES", { matchCase: true }],
      ["SMITH ^^p v JONES", { matchCase: false }],
    ]);
    expect(select).toHaveBeenCalledOnce();
    expect(sync).toHaveBeenCalledTimes(3);
  });

  it("selects the first place the text appears and says it found it", async () => {
    const word = fakeWord(2);
    await expect(selectText("[2020] SGCA 1")).resolves.toBe(true);
    expect(word.selected).toEqual([0]);
    expect(word.options[0]).toEqual({ matchCase: true });
  });

  it("says when the text is not in the document", async () => {
    fakeWord(0);
    await expect(selectText("[2031] SGHC 999")).resolves.toBe(false);
  });

  it("refuses a partial long quote on hosts without WordApi 1.3", async () => {
    const word = fakeWord(1);
    await expect(selectText("x".repeat(300))).resolves.toBe(false);
    expect(word.selected).toEqual([]);
  });
});

describe("insertText safe default and read-only guard (#188)", () => {
  it("defaults to safe cursor append ('end') rather than overwriting selected text", async () => {
    const insert = vi.fn();
    vi.stubGlobal("Office", { context: { document: { mode: "readWrite" } }, DocumentMode: { ReadOnly: "readOnly" } });
    vi.stubGlobal("Word", {
      InsertLocation: { replace: "Replace", end: "End" },
      run: async (fn: (ctx: unknown) => Promise<void>) => fn({ document: { getSelection: () => ({ insertText: insert }) }, sync: async () => {} }),
    });
    await insertText("Suggested clause");
    expect(insert).toHaveBeenCalledWith("Suggested clause\r", "End");
  });

  it("refuses default 'end' insert in ReadOnly mode before calling Word", async () => {
    const run = vi.fn();
    vi.stubGlobal("Office", { context: { document: { mode: "readOnly" } }, DocumentMode: { ReadOnly: "readOnly" } });
    vi.stubGlobal("Word", { run });
    await expect(insertText("Appended clause")).rejects.toThrow("This document is read-only. Switch to editing mode to insert text.");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses explicit 'end' insert in ReadOnly mode before calling Word", async () => {
    const run = vi.fn();
    vi.stubGlobal("Office", { context: { document: { mode: "readOnly" } }, DocumentMode: { ReadOnly: "readOnly" } });
    vi.stubGlobal("Word", { run });
    await expect(insertText("Appended clause", "end")).rejects.toThrow("This document is read-only. Switch to editing mode to insert text.");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses explicit 'replace' in ReadOnly mode before calling Word", async () => {
    const run = vi.fn();
    vi.stubGlobal("Office", { context: { document: { mode: "readOnly" } }, DocumentMode: { ReadOnly: "readOnly" } });
    vi.stubGlobal("Word", { run });
    await expect(insertText("Replacement", "replace")).rejects.toThrow("This document is read-only. Switch to editing mode to replace text.");
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["readWrite", undefined])("allows explicit replace when document mode is %s", async (mode) => {
    const insert = vi.fn();
    vi.stubGlobal("Office", { context: { document: { mode } }, DocumentMode: { ReadOnly: "readOnly" } });
    vi.stubGlobal("Word", {
      InsertLocation: { replace: "Replace", end: "End" },
      run: async (fn: (ctx: unknown) => Promise<void>) => fn({ document: { getSelection: () => ({ insertText: insert }) }, sync: async () => {} }),
    });
    await insertText("Replacement", "replace");
    expect(insert).toHaveBeenCalledWith("Replacement", "Replace");
  });
});

describe("selectText search text (#106)", () => {
  it("escapes Word's caret codes so ^ is searched literally", async () => {
    const word = fakeWord(1);
    await selectText("Smith ^p v Jones");
    expect(word.searched[0]).toBe("Smith ^^p v Jones");
  });

  it("collapses spaces, tabs, line breaks and no-break spaces to single spaces", async () => {
    const word = fakeWord(1);
    await selectText("[2020]\u00a0SGCA\n 1");
    expect(word.searched[0]).toBe("[2020] SGCA 1");
  });

  it("does not select a truncated quote ending at a surrogate pair", async () => {
    const word = fakeWord(1);
    await selectText("a".repeat(254) + "\u{1F600}" + "b");
    expect(word.selected).toEqual([]);
  });
});

// The range fake searches real offsets, so duplicate starts and mismatched interiors matter.
function reviewHost(text: string, version = 1.5, mode = "readWrite") {
  const select = vi.fn();
  const insertComment = vi.fn();
  const insert = vi.fn();
  const modes: unknown[] = [];
  let tracking: unknown = "TrackMineOnly";
  const search = vi.fn((query: string, options: { matchCase: boolean }) => {
    const literal = query.replace(/\^\^/g, "^");
    const haystack = options.matchCase ? text : text.toLowerCase();
    const needle = options.matchCase ? literal : literal.toLowerCase();
    const items = [];
    for (let offset = haystack.indexOf(needle); offset >= 0; offset = haystack.indexOf(needle, offset + 1)) {
      items.push(range(offset, offset + literal.length));
    }
    return { items, load: vi.fn() };
  });
  function range(start: number, end: number): object {
    return {
      start, end, text: text.slice(start, end), load: vi.fn(),
      expandTo: (other: { start: number; end: number }) => range(Math.min(start, other.start), Math.max(end, other.end)),
      select: () => select(text.slice(start, end)),
      insertComment: (comment: string) => insertComment(text.slice(start, end), comment),
      insertText: (replacement: string, location: string) => insert(text.slice(start, end), replacement, location, tracking),
    };
  }
  const document = {
    body: { search }, load: vi.fn(),
    get changeTrackingMode() { return tracking; },
    set changeTrackingMode(value: unknown) { modes.push(value); tracking = value; },
  };
  const sync = vi.fn(async () => {});
  const isSetSupported = vi.fn((set: string, required: string) => set === "WordApi" && Number(required) <= version);
  vi.stubGlobal("Office", { context: { requirements: { isSetSupported }, document: { mode } }, DocumentMode: { ReadOnly: "readOnly" } });
  vi.stubGlobal("Word", {
    run: async (fn: (ctx: unknown) => Promise<unknown>) => fn({ document, sync }),
    InsertLocation: { replace: "Replace", end: "End" }, ChangeTrackingMode: { trackAll: "TrackAll" },
  });
  return { select, insertComment, insert, document, modes, sync, search, isSetSupported };
}

describe("Review document actions (#166, P0-3)", () => {
  const quote = "Shared start " + "a".repeat(660) + " ending 😀 ^p";

  it("anchors the full long quote past a duplicate prefix and verifies its interior", async () => {
    const host = reviewHost(quote.replace("ending", "wrong ending") + " separator " + quote);
    await expect(selectText(quote)).resolves.toBe(true);
    expect(host.select).toHaveBeenCalledExactlyOnceWith(quote);
    expect(host.isSetSupported).toHaveBeenCalledWith("WordApi", "1.3");
    expect(host.search.mock.calls.every(([query]) => query.length <= 255)).toBe(true);
  });

  it("does not select a long quote when only its endpoints match", async () => {
    const host = reviewHost(quote.slice(0, 330) + "changed interior" + quote.slice(346));
    await expect(selectText(quote)).resolves.toBe(false);
    expect(host.select).not.toHaveBeenCalled();
  });

  it("retries full long quote matching without case sensitivity", async () => {
    const host = reviewHost(quote.toUpperCase());
    await expect(selectText(quote)).resolves.toBe(true);
    expect(host.select).toHaveBeenCalledWith(quote.toUpperCase());
  });

  it("adds a native comment to the full quote on WordApi 1.4", async () => {
    const host = reviewHost(quote, 1.4);
    await expect(addReviewComment(quote, "Clarify liability")).resolves.toBe("added");
    expect(host.insertComment).toHaveBeenCalledExactlyOnceWith(quote, "Clarify liability");
    expect(host.isSetSupported).toHaveBeenCalledWith("WordApi", "1.4");
  });

  it.each([[1.3, "readWrite"], [1.4, "readOnly"]])("falls back to selecting for comments on %s / %s", async (version, mode) => {
    const host = reviewHost("Original quote", version, mode);
    await expect(addReviewComment("Original quote", "Clarify liability")).resolves.toBe("selected");
    expect(host.select).toHaveBeenCalledWith("Original quote");
    expect(host.insertComment).not.toHaveBeenCalled();
  });

  it.each([[1.3, "readWrite"], [1.4, "readWrite"]])("refuses tracked apply on WordApi %s with calm plain-English message", async (version, mode) => {
    const host = reviewHost("Original quote", version, mode);
    await expect(applyReviewChange("Original quote", "Replacement")).rejects.toThrow(
      "Applying edits with Track Changes requires a newer version of Microsoft Word.",
    );
    expect(host.isSetSupported).toHaveBeenCalledWith("WordApi", "1.5");
    expect(host.insert).not.toHaveBeenCalled();
    expect(host.modes).toEqual([]);
  });

  it("refuses tracked apply in read-only mode without WordApi jargon", async () => {
    const host = reviewHost("Original quote", 1.5, "readOnly");
    const promise = applyReviewChange("Original quote", "Replacement");
    await expect(promise).rejects.toThrow("This document is read-only. Switch to editing mode to apply changes with Track Changes.");
    await expect(promise).rejects.not.toThrow(/WordApi/i);
    expect(host.insert).not.toHaveBeenCalled();
    expect(host.modes).toEqual([]);
  });

  it("applies to the anchored quote with tracking on WordApi 1.5 and restores the prior mode", async () => {
    const host = reviewHost(quote, 1.5);
    await expect(applyReviewChange(quote, "Replacement")).resolves.toBe(true);
    expect(host.isSetSupported).toHaveBeenCalledWith("WordApi", "1.5");
    expect(host.insert).toHaveBeenCalledExactlyOnceWith(quote, "Replacement", "Replace", "TrackAll");
    expect(host.modes).toEqual(["TrackAll", "TrackMineOnly"]);
    expect(host.document.changeTrackingMode).toBe("TrackMineOnly");
  });

  it.each(["enable", "replace"])("restores tracking after a failed %s sync", async (stage) => {
    const host = reviewHost("Original quote", 1.5);
    host.sync.mockImplementation(async () => {
      if (host.modes.length === 1 && (stage === "enable" || host.insert.mock.calls.length)) {
        throw new Error("Apply failed");
      }
    });
    await expect(applyReviewChange("Original quote", "Replacement")).rejects.toThrow("Apply failed");
    expect(host.modes).toEqual(["TrackAll", "TrackMineOnly"]);
    expect(host.sync.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it("does not write undefined to changeTrackingMode if loading priorMode fails", async () => {
    const host = reviewHost("Original quote", 1.5);
    let calls = 0;
    host.sync.mockImplementation(async () => {
      calls++;
      // Call 1: findQuote search; Call 2: load("changeTrackingMode")
      if (calls === 2) throw new Error("Load tracking mode failed");
    });
    await expect(applyReviewChange("Original quote", "Replacement")).rejects.toThrow("Load tracking mode failed");
    expect(host.modes).toEqual([]);
  });

  it("never masks the real apply error if restoring changeTrackingMode throws a secondary RichApi error", async () => {
    const host = reviewHost("Original quote", 1.5);
    let calls = 0;
    host.sync.mockImplementation(async () => {
      calls++;
      if (calls === 4) throw new Error("Primary replace failure");
      if (calls === 5) throw new Error("Secondary RichApi.Error on restore");
    });
    await expect(applyReviewChange("Original quote", "Replacement")).rejects.toThrow("Primary replace failure");
    expect(host.modes).toEqual(["TrackAll", "TrackMineOnly"]);
  });

  it("does not mutate when the quoted text is missing", async () => {
    const host = reviewHost("Unrelated text", 1.5);
    await expect(applyReviewChange("Missing quote", "Replacement")).resolves.toBe(false);
    await expect(addReviewComment("Missing quote", "Comment")).resolves.toBe("not-found");
    expect(host.insert).not.toHaveBeenCalled();
    expect(host.insertComment).not.toHaveBeenCalled();
    expect(host.modes).toEqual([]);
  });
});

it("keeps escaped carets and surrogate pairs intact at long quote endpoints", async () => {
  const quote = "a".repeat(250) + "^😀^p" + "b".repeat(300) + "^😀";
  const host = reviewHost(quote, 1.5);
  await expect(selectText(quote)).resolves.toBe(true);
  expect(host.select).toHaveBeenCalledWith(quote);
  expect(host.search.mock.calls.some(([query]) => query.includes("^^😀"))).toBe(true);
  for (const [query] of host.search.mock.calls) {
    expect(query.length).toBeLessThanOrEqual(255);
    expect(query).not.toMatch(/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/);
  }
});
