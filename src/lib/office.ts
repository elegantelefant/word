// ABOUTME: Office.js Word API helpers for reading/writing document content.
// ABOUTME: Wraps Word.run() calls into simple async functions.

export async function getSelectedText(): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    const selection = ctx.document.getSelection();
    selection.load("text");
    await ctx.sync();
    return selection.text;
  });
}

export async function getDocumentBody(): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    const body = ctx.document.body;
    body.load("text");
    await ctx.sync();
    return body.text;
  });
}

export async function insertText(text: string, location: "replace" | "end" = "replace"): Promise<void> {
  if (location === "replace" && typeof Office !== "undefined" &&
    Office.context?.document?.mode !== undefined && Office.context.document.mode === Office.DocumentMode?.ReadOnly) {
    throw new Error("This document is read-only. Switch to editing mode to replace text.");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    const selection = ctx.document.getSelection();
    const insertLocation = location === "replace" ? Word.InsertLocation.replace : Word.InsertLocation.end;
    // Appended drafts must not run into the document text after the cursor.
    const insertedText = location === "end" && !/[\r\n]$/.test(text) ? `${text}\r` : text;
    selection.insertText(insertedText, insertLocation);
    await ctx.sync();
  });
}

export function isOfficeReady(): boolean {
  return typeof Office !== "undefined" && typeof Word !== "undefined";
}

// Word's search takes a short string (255 characters is our reading of Word's limit, unverified);
// a longer citation is matched on its opening characters.
const SEARCH_TEXT_LIMIT = 255;

/** The citation as Word can search it: one space between words, caret codes escaped, cut on whole characters. */
function searchableText(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim(); // \s also matches no-break spaces
  let cut = "";
  for (const char of collapsed) {
    const piece = char === "^" ? "^^" : char;
    if (cut.length + piece.length > SEARCH_TEXT_LIMIT) break;
    cut += piece;
  }
  return cut.trimEnd();
}

/** Selects the first place `text` appears in the document; false when it does not appear. */
export async function selectText(text: string): Promise<boolean> {
  const query = searchableText(text);
  if (!query) return false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    let matches = ctx.document.body.search(query, { matchCase: true });
    matches.load("items");
    await ctx.sync();
    if (matches.items.length === 0) {
      matches = ctx.document.body.search(query, { matchCase: false });
      matches.load("items");
      await ctx.sync();
    }
    if (matches.items.length === 0) return false;
    matches.items[0].select();
    await ctx.sync();
    return true;
  });
}
