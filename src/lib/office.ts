// ABOUTME: Office.js Word API helpers for reading/writing document content.
// ABOUTME: Wraps Word.run() calls into simple async functions.

import { findQuote } from "./quote-anchor";

function isDocumentReadOnly(): boolean {
  return typeof Office !== "undefined" &&
    Office.context?.document?.mode !== undefined &&
    Office.context.document.mode === Office.DocumentMode?.ReadOnly;
}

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

export async function insertText(text: string, location: "replace" | "end" = "end"): Promise<void> {
  if (isDocumentReadOnly()) {
    throw new Error(
      location === "replace"
        ? "This document is read-only. Switch to editing mode to replace text."
        : "This document is read-only. Switch to editing mode to insert text.",
    );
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

/** Selects the first complete quote in the document, retrying without case sensitivity. */
export async function selectText(text: string): Promise<boolean> {
  if (!text.trim()) return false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    const range = await findQuote(ctx, text);
    if (!range) return false;
    range.select();
    await ctx.sync();
    return true;
  });
}

function canComment(): boolean {
  return typeof Office !== "undefined" &&
    !!Office.context?.requirements?.isSetSupported("WordApi", "1.4") &&
    !isDocumentReadOnly();
}

function canTrackChanges(): boolean {
  return typeof Office !== "undefined" &&
    !!Office.context?.requirements?.isSetSupported("WordApi", "1.5") &&
    !isDocumentReadOnly();
}

/** Older and read-only hosts can still show the finding's quote without writing to Word. */
export async function addReviewComment(quote: string, comment: string): Promise<"added" | "selected" | "not-found"> {
  if (!canComment()) return await selectText(quote) ? "selected" : "not-found";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    const range = await findQuote(ctx, quote);
    if (!range) return "not-found";
    range.insertComment(comment);
    await ctx.sync();
    return "added";
  });
}

/** Replaces the finding's quote, preserving the user's tracking mode even if the edit fails. */
export async function applyReviewChange(quote: string, replacement: string): Promise<boolean> {
  if (!canTrackChanges()) {
    throw new Error(
      isDocumentReadOnly()
        ? "This document is read-only. Switch to editing mode to apply changes with Track Changes."
        : "Applying edits with Track Changes requires a newer version of Microsoft Word.",
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Word as any).run(async (ctx: any) => {
    const range = await findQuote(ctx, quote);
    if (!range) return false;
    let priorMode: unknown;
    try {
      ctx.document.load("changeTrackingMode");
      await ctx.sync();
      priorMode = ctx.document.changeTrackingMode;
      ctx.document.changeTrackingMode = Word.ChangeTrackingMode.trackAll;
      // Commit tracking separately so it is enabled before queuing the replacement.
      await ctx.sync();
      range.insertText(replacement, Word.InsertLocation.replace);
      await ctx.sync();
      return true;
    } finally {
      if (priorMode !== undefined) {
        try {
          ctx.document.changeTrackingMode = priorMode;
          await ctx.sync();
        } catch {
          // Best-effort restore: never mask the original error with a secondary RichApi error.
        }
      }
    }
  });
}
