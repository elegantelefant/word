// ABOUTME: Tests the Outlook boundary (lib/mailbox): reading the open message and inserting into a draft.
// ABOUTME: Only Office.context.mailbox is replaced, by agent_tests/mailbox-stub.

import { describe, it, expect, afterEach, vi } from "vitest";
import { MAIL_HOST, isComposing, isMailboxReady, onItemChanged } from "@/lib/mailbox";
import { stubMailbox } from "./mailbox-stub";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mailbox host", () => {
  it("is not ready outside Outlook", () => {
    expect(isMailboxReady()).toBe(false);
  });

  it("is ready with a message open", () => {
    stubMailbox({ mode: "read", body: "Hello" });
    expect(isMailboxReady()).toBe(true);
  });

  it("tells reading a message from writing one", () => {
    stubMailbox({ mode: "read", body: "Hello" });
    expect(isComposing()).toBe(false);
    stubMailbox({ mode: "compose", body: "Hello" });
    expect(isComposing()).toBe(true);
  });

  it("reads the message body as plain text", async () => {
    stubMailbox({ mode: "read", body: "Please see [2020] SGCA 1." });
    await expect(MAIL_HOST.body()).resolves.toBe("Please see [2020] SGCA 1.");
  });

  it("reads the selected text of a draft", async () => {
    stubMailbox({ mode: "compose", body: "Whole draft", selected: "just this" });
    Office.context.mailbox.item.getSelectedDataAsync = vi.fn((_type, done) => {
      done({ status: "succeeded", value: { data: "just this", sourceProperty: "body" } });
    });
    await expect(MAIL_HOST.selection()).resolves.toBe("just this");
  });

  it("has no selection to read in a received message", async () => {
    stubMailbox({ mode: "read", body: "Whole message" });
    await expect(MAIL_HOST.selection()).resolves.toBe("");
  });

  it.each(["name", "code", "throw"])("treats InvalidSelection from %s as no selection", async (mode) => {
    stubMailbox({ mode: "compose", body: "Draft" });
    Office.context.mailbox.item.getSelectedDataAsync = vi.fn((_type, done) => {
      if (mode === "throw") throw Object.assign(new Error("Invalid selection"), { name: "InvalidSelection" });
      done({ status: "failed", error: { message: "Invalid selection", ...(mode === "name" ? { name: "InvalidSelection" } : { code: 9024 }) } });
    });
    await expect(MAIL_HOST.selection()).resolves.toBe("");
  });

  it("keeps unexpected selection failures visible", async () => {
    stubMailbox({ mode: "compose", body: "Draft", failWith: "Access denied" });
    await expect(MAIL_HOST.selection()).rejects.toThrow("Access denied");
  });

  it.each(["subject", "to", "cc", "", undefined])("ignores selected %s text", async (sourceProperty) => {
    stubMailbox({ mode: "compose", body: "Draft" });
    Office.context.mailbox.item.getSelectedDataAsync = vi.fn((_type, done) => {
      done({ status: "succeeded", value: { data: "Not body text", sourceProperty } });
    });
    await expect(MAIL_HOST.selection()).resolves.toBe("");
  });

  it("reads an explicit body selection", async () => {
    stubMailbox({ mode: "compose", body: "Draft" });
    Office.context.mailbox.item.getSelectedDataAsync = vi.fn((_type, done) => {
      done({ status: "succeeded", value: { data: "Body text", sourceProperty: "body" } });
    });
    await expect(MAIL_HOST.selection()).resolves.toBe("Body text");
  });

  it("does not mistake a read item without displayReplyForm for a draft", () => {
    stubMailbox({ mode: "read", body: "Received" });
    Object.assign(Office.context.mailbox.item, { displayReplyForm: undefined, subject: "Received subject" });
    expect(isComposing()).toBe(false);
  });

  it("requires a writable body for composing", () => {
    vi.stubGlobal("Office", { context: { mailbox: { item: {} } } });
    expect(isComposing()).toBe(false);
  });

  it("adds available read metadata to the message context", async () => {
    stubMailbox({ mode: "read", body: "Please sign." });
    Object.assign(Office.context.mailbox.item, {
      subject: "NDA", from: { displayName: "Acme", emailAddress: "acme@example.com" },
      to: [{ displayName: "Lawyer", emailAddress: "lawyer@example.com" }],
      dateTimeCreated: new Date("2026-12-01T10:00:00Z"),
    });
    await expect(MAIL_HOST.body()).resolves.toBe(
      "Subject: NDA\nFrom: Acme <acme@example.com>\nTo: Lawyer <lawyer@example.com>\nDate: 2026-12-01T10:00:00.000Z\n\nPlease sign.",
    );
  });

  it("reads compose metadata asynchronously", async () => {
    stubMailbox({ mode: "compose", body: "Draft body" });
    const property = (value: unknown) => ({ getAsync: (done: (result: unknown) => void) => done({ status: "succeeded", value }) });
    Object.assign(Office.context.mailbox.item, {
      subject: property("Re: NDA"), from: property({ emailAddress: "lawyer@example.com" }),
      to: property([{ emailAddress: "acme@example.com" }]),
    });
    await expect(MAIL_HOST.body()).resolves.toBe(
      "Subject: Re: NDA\nFrom: lawyer@example.com\nTo: acme@example.com\n\nDraft body",
    );
  });

  it("leaves a whitespace-only body empty even with metadata", async () => {
    stubMailbox({ mode: "read", body: "  \n " });
    Object.assign(Office.context.mailbox.item, { subject: "NDA" });
    await expect(MAIL_HOST.body()).resolves.toBe("");
  });

  it("subscribes to mailbox ItemChanged and removes the same handler", () => {
    const addHandlerAsync = vi.fn();
    const removeHandlerAsync = vi.fn();
    vi.stubGlobal("Office", {
      EventType: { ItemChanged: "olkItemChanged" },
      context: { mailbox: { addHandlerAsync, removeHandlerAsync } },
    });
    const changed = vi.fn();
    const stop = onItemChanged(changed);
    expect(addHandlerAsync).toHaveBeenCalledWith("olkItemChanged", changed);
    addHandlerAsync.mock.calls[0][1]();
    expect(changed).toHaveBeenCalledOnce();
    stop();
    expect(removeHandlerAsync).toHaveBeenCalledWith("olkItemChanged", { handler: changed });
  });

  it("inserts text at the cursor of a draft", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: "" });
    await MAIL_HOST.insert("Thanks, agreed.");
    expect(inserted).toEqual(["Thanks, agreed."]);
  });

  it("rejects with Outlook's own message when a call fails", async () => {
    stubMailbox({ mode: "compose", body: "", failWith: "The item is not available." });
    await expect(MAIL_HOST.body()).rejects.toThrow("The item is not available.");
  });

  it("cannot select found text, so panels offer no 'show' link", () => {
    expect(MAIL_HOST.select).toBeUndefined();
  });
});
