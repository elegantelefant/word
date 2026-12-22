// ABOUTME: Tests the Outlook boundary (lib/mailbox): reading the open message and inserting into a draft.
// ABOUTME: Only Office.context.mailbox is replaced, by agent_tests/mailbox-stub.

import { describe, it, expect, afterEach, vi } from "vitest";
import {
  MAIL_HOST,
  MAX_ATTACHMENT_BYTES,
  buildRfc5322Eml,
  getSharedMailboxInfo,
  isComposing,
  isMailboxReady,
  listAttachments,
  onItemChanged,
  openReplyForm,
  readAttachmentContent,
  readCurrentEmailEml,
  sanitizeHeaderValue,
  supportsAttachmentContent,
} from "@/lib/mailbox";
import { MAX_REPLY_HTML_BYTES, renderReplyHtml, utf8ByteLength } from "@/lib/reply-html";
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

  it("renders Markdown as safe HTML for an HTML compose body", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: "" });
    Object.assign(Office.CoercionType, { Html: "html" });
    Object.assign(Office.context.mailbox.item.body, {
      getTypeAsync: (done: (result: unknown) => void) => done({ status: "succeeded", value: "html" }),
    });
    const insert = vi.spyOn(Office.context.mailbox.item.body, "setSelectedDataAsync");
    await MAIL_HOST.insert("# Reply\n\nThanks **very much** and *agreed*.\nSee [terms](https://example.com/terms?a=1&b=2).\n\n- First\n- Second\n\n1. One\n2. Two\n\n> Quoted\n\n```\nx < y\n```");
    expect(insert.mock.calls[0][1]).toEqual({ coercionType: "html" });
    const html = document.createElement("div");
    html.innerHTML = inserted[0];
    expect(html.querySelector("h1")).toHaveTextContent("Reply");
    expect(html.querySelector("strong")).toHaveTextContent("very much");
    expect(html.querySelector("em")).toHaveTextContent("agreed");
    expect(html.querySelector("br")).not.toBeNull();
    expect(html.querySelector("a")).toHaveAttribute("href", "https://example.com/terms?a=1&b=2");
    expect([...html.querySelectorAll("ul li")].map((li) => li.textContent)).toEqual(["First", "Second"]);
    expect(html.querySelectorAll("ol li")).toHaveLength(2);
    expect(html.querySelector("blockquote")).toHaveTextContent("Quoted");
    expect(html.querySelector("pre code")).toHaveTextContent("x < y");
  });

  it("escapes raw HTML and drops unsafe Markdown links and remote images", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: "" });
    Object.assign(Office.CoercionType, { Html: "html" });
    Object.assign(Office.context.mailbox.item.body, {
      getTypeAsync: (done: (result: unknown) => void) => done({ status: "succeeded", value: "html" }),
    });
    await MAIL_HOST.insert('<script>alert(1)</script><img src=x onerror="alert(1)"> & [bad](javascript:alert) [encoded](java&#x73;cript:alert) ![pixel](https://example.com/pixel) [mail](mailto:lawyer@example.com)');
    const html = document.createElement("div");
    html.innerHTML = inserted[0];
    expect(html.querySelector("script, img, iframe, svg, [onerror]")).toBeNull();
    expect([...html.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["mailto:lawyer@example.com"]);
    expect(html.textContent).toContain('<script>alert(1)</script><img src=x onerror="alert(1)"> & bad encoded pixel mail');
  });

  it("keeps Markdown as plain text for a text compose body", async () => {
    const { inserted } = stubMailbox({ mode: "compose", body: "" });
    Object.assign(Office.context.mailbox.item.body, {
      getTypeAsync: (done: (result: unknown) => void) => done({ status: "succeeded", value: Office.CoercionType.Text }),
    });
    const insert = vi.spyOn(Office.context.mailbox.item.body, "setSelectedDataAsync");
    await MAIL_HOST.insert("Thanks **very much**.\nNext line.");
    expect(inserted).toEqual(["Thanks **very much**.\nNext line."]);
    expect(insert.mock.calls[0][1]).toEqual({ coercionType: Office.CoercionType.Text });
  });

  it("rejects with Outlook's own message when a call fails", async () => {
    stubMailbox({ mode: "compose", body: "", failWith: "The item is not available." });
    await expect(MAIL_HOST.body()).rejects.toThrow("The item is not available.");
  });

  it("cannot select found text, so panels offer no 'show' link", () => {
    expect(MAIL_HOST.select).toBeUndefined();
  });
});

describe("Outlook attachments (Mailbox 1.8)", () => {
  it("lists non-inline attachments, skips isInline, and flags >25 MB", () => {
    stubMailbox({ mode: "read", body: "Attached." });
    Object.assign(Office.context.mailbox.item, {
      attachments: [
        { id: "a1", name: "NDA.docx", size: MAX_ATTACHMENT_BYTES, contentType: "", attachmentType: "file", isInline: false },
        { id: "a2", name: "logo.png", size: 1024, contentType: "image/png", attachmentType: "file", isInline: true },
        { id: "a3", name: "Big.pdf", size: MAX_ATTACHMENT_BYTES + 1, contentType: "application/pdf", attachmentType: "file", isInline: false },
      ],
    });
    const attachments = listAttachments();
    expect(attachments.map((a) => ({ id: a.id, name: a.name, tooLarge: a.tooLarge }))).toEqual([
      { id: "a1", name: "NDA.docx", tooLarge: false },
      { id: "a3", name: "Big.pdf", tooLarge: true },
    ]);
    expect(attachments[0]!.contentType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  });

  it("gates attachment content reading on Mailbox 1.8", () => {
    stubMailbox({ mode: "read", body: "Attached." });
    expect(supportsAttachmentContent()).toBe(false);

    Object.assign(Office.context.mailbox.item, {
      getAttachmentContentAsync: vi.fn(),
    });
    Object.assign(Office.context, {
      requirements: { isSetSupported: (set: string, version: string) => set === "Mailbox" && version === "1.4" },
    });
    expect(supportsAttachmentContent()).toBe(false);

    Object.assign(Office.context, {
      requirements: { isSetSupported: (set: string, version: string) => set === "Mailbox" && version === "1.8" },
    });
    expect(supportsAttachmentContent()).toBe(true);
  });

  it("reads base64 attachment content via getAttachmentContentAsync", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const getAttachmentContentAsync = vi.fn((_id: string, done: (res: unknown) => void) =>
      done({ status: "succeeded", value: { content: btoa("Hello NDA"), format: "base64" } }));
    Object.assign(Office.context.mailbox.item, { getAttachmentContentAsync });

    const result = await readAttachmentContent({
      id: "a1",
      name: "NDA.pdf",
      size: 9,
      contentType: "application/pdf",
      attachmentType: "file",
      tooLarge: false,
    });
    expect(getAttachmentContentAsync).toHaveBeenCalledWith("a1", expect.any(Function));
    expect(result.kind).toBe("bytes");
    if (result.kind === "bytes") {
      expect(new TextDecoder().decode(result.bytes)).toBe("Hello NDA");
      expect(result.contentType).toBe("application/pdf");
    }
  });

  it("rejects attachments over 25 MB before calling getAttachmentContentAsync", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const getAttachmentContentAsync = vi.fn();
    Object.assign(Office.context.mailbox.item, { getAttachmentContentAsync });

    await expect(readAttachmentContent({
      id: "a-big",
      name: "Huge.pdf",
      size: MAX_ATTACHMENT_BYTES + 1,
      contentType: "application/pdf",
      attachmentType: "file",
      tooLarge: true,
    })).rejects.toThrow(/25 MB/);
    expect(getAttachmentContentAsync).not.toHaveBeenCalled();
  });

  it("enforces the 25 MB cap on decoded base64 content even when metadata size is stale", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    // Encoded string representing > 25 MB (over 34.9M base64 chars; check uses length estimate before atob)
    const oversizedBase64 = "AAAA".repeat(Math.ceil((MAX_ATTACHMENT_BYTES + 3) / 3));
    Object.assign(Office.context.mailbox.item, {
      getAttachmentContentAsync: (_id: string, done: (res: unknown) => void) =>
        done({ status: "succeeded", value: { content: oversizedBase64, format: "base64" } }),
    });

    await expect(readAttachmentContent({
      id: "a-stale",
      name: "Stale.pdf",
      size: 100,
      contentType: "application/pdf",
      attachmentType: "file",
      tooLarge: false,
    })).rejects.toThrow(/25 MB/);
  });

  it("returns Url cloud attachments without calling fetch()", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    Object.assign(Office.context.mailbox.item, {
      getAttachmentContentAsync: (_id: string, done: (res: unknown) => void) =>
        done({ status: "succeeded", value: { content: "https://contoso.sharepoint.com/nda.docx", format: "url" } }),
    });

    const result = await readAttachmentContent({
      id: "a-cloud",
      name: "nda.docx",
      size: 1024,
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      attachmentType: "cloud",
      tooLarge: false,
    });
    expect(result).toEqual({
      kind: "url",
      name: "nda.docx",
      url: "https://contoso.sharepoint.com/nda.docx",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("CRLF-safe RFC-5322 .eml builder and shared-mailbox detection", () => {
  it("strips CR, LF, and NUL from header values so injected headers are impossible", () => {
    expect(sanitizeHeaderValue("NDA\r\nBcc: evil@attacker.test\nX-Test: 1\0")).toBe(
      "NDA Bcc: evil@attacker.test X-Test: 1",
    );

    const eml = buildRfc5322Eml({
      subject: "NDA\r\nBcc: evil@attacker.test\r\n\r\nInjected",
      from: { displayName: "Alice\r\nTo: hijack@evil.test", emailAddress: "alice@example.com\n" },
      to: [{ displayName: "Bob\r\nCc: spy@evil.test", emailAddress: "bob@example.com" }],
      date: new Date("2026-12-01T10:00:00Z"),
      messageId: "<msg-1@example.com>\r\nX-Evil: true",
      body: "Line 1\nLine 2\r\nLine 3",
    });

    const [headerBlock, ...bodyParts] = eml.split("\r\n\r\n");
    const headerLines = headerBlock!.split("\r\n");
    expect(headerLines.some((line) => /^Bcc:/i.test(line))).toBe(false);
    expect(headerLines.some((line) => /^X-Evil:/i.test(line))).toBe(false);
    expect(headerLines.some((line) => /^Cc:/i.test(line))).toBe(false);
    expect(headerLines.some((line) => /^Subject: NDA Bcc: evil@attacker\.test Injected$/.test(line))).toBe(true);
    expect(headerLines).toContain("MIME-Version: 1.0");
    expect(headerLines).toContain('Content-Type: text/plain; charset="utf-8"');
    expect(bodyParts.join("\r\n\r\n")).toBe("Line 1\r\nLine 2\r\nLine 3");
  });

  it("reads the current Outlook message as an RFC-5322 .eml without duplicating metadata in the body", async () => {
    stubMailbox({ mode: "read", body: "Please sign today." });
    Object.assign(Office.context.mailbox.item, {
      subject: "Re: Master Services Agreement / 2026",
      from: { displayName: "Acme Legal", emailAddress: "legal@acme.test" },
      to: [{ emailAddress: "counsel@firm.test" }],
      dateTimeCreated: new Date("2026-12-01T10:00:00Z"),
    });

    const eml = await readCurrentEmailEml();
    expect(eml.filename).toMatch(/\.eml$/);
    expect(eml.filename).not.toContain("/");
    const [, body] = eml.content.split("\r\n\r\n");
    expect(body).toBe("Please sign today.");
    expect(new TextDecoder().decode(eml.bytes)).toBe(eml.content);
  });

  it("detects a shared mailbox via getSharedPropertiesAsync", async () => {
    stubMailbox({ mode: "read", body: "Shared inbox email." });
    Object.assign(Office.context.mailbox, { userProfile: { emailAddress: "alice@firm.test" } });
    Object.assign(Office.context.mailbox.item, {
      getSharedPropertiesAsync: (done: (res: unknown) => void) =>
        done({ status: "succeeded", value: { owner: "deals@firm.test" } }),
    });
    await expect(getSharedMailboxInfo()).resolves.toEqual({ isShared: true, owner: "deals@firm.test" });

    // Own mailbox matches userProfile -> not shared
    Object.assign(Office.context.mailbox.item, {
      getSharedPropertiesAsync: (done: (res: unknown) => void) =>
        done({ status: "succeeded", value: { owner: "ALICE@firm.test" } }),
    });
    await expect(getSharedMailboxInfo()).resolves.toEqual({ isShared: false });

    // Failed call (Outlook non-shared item) -> not shared
    Object.assign(Office.context.mailbox.item, {
      getSharedPropertiesAsync: (done: (res: unknown) => void) =>
        done({ status: "failed", error: { message: "Not a shared item" } }),
    });
    await expect(getSharedMailboxInfo()).resolves.toEqual({ isShared: false });
  });
});

describe("reply-html sanitizer, 30_000B cap, and displayReplyForm", () => {
  it("sanitizes unsafe HTML/URLs and enforces the 30_000 UTF-8 byte cap cleanly", () => {
    const unsafe = renderReplyHtml(
      '<script>alert(1)</script><iframe src="https://evil.test"></iframe> [ok](https://elefant.legal) [bad](javascript:alert(1)) [data](data:text/html,x) ![img](https://evil.test/px.png)',
    );
    expect(unsafe.truncated).toBe(false);
    expect(unsafe.byteLength).toBeLessThanOrEqual(MAX_REPLY_HTML_BYTES);
    const root = document.createElement("div");
    root.innerHTML = unsafe.html;
    expect(root.querySelector("script, iframe, img, svg, [onerror]")).toBeNull();
    expect([...root.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://elefant.legal"]);

    // Multi-byte UTF-8 input exceeding 30_000 bytes
    const huge = Array.from({ length: 400 }, (_, i) => `Paragraph ${i}: 法律条文 — ${"あ".repeat(40)}`).join("\n\n");
    const capped = renderReplyHtml(huge, MAX_REPLY_HTML_BYTES);
    expect(capped.truncated).toBe(true);
    expect(capped.byteLength).toBeLessThanOrEqual(MAX_REPLY_HTML_BYTES);
    expect(utf8ByteLength(capped.html)).toBe(capped.byteLength);
    expect(capped.html.endsWith("</p>")).toBe(true);
  });

  it("opens displayReplyForm with sanitized HTML when within 30_000B", async () => {
    stubMailbox({ mode: "read", body: "Hello" });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });

    const res = await openReplyForm("Thanks **very much**.\n\n<script>x</script>");
    expect(res.ok).toBe(true);
    expect(displayReplyForm).toHaveBeenCalledOnce();
    const arg = displayReplyForm.mock.calls[0]![0] as { htmlBody: string };
    expect(utf8ByteLength(arg.htmlBody)).toBeLessThanOrEqual(MAX_REPLY_HTML_BYTES);
    expect(arg.htmlBody).toContain("<strong>very much</strong>");
    expect(arg.htmlBody).not.toContain("<script>");
  });

  it("refuses displayReplyForm when sanitized HTML exceeds 30_000B", async () => {
    stubMailbox({ mode: "read", body: "Hello" });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });

    const huge = "A".repeat(31_000);
    const res = await openReplyForm(huge);
    expect(res).toMatchObject({ ok: false, reason: "too_large" });
    expect(displayReplyForm).not.toHaveBeenCalled();
  });

  it("returns failed when displayReplyForm throws and unsupported when missing", async () => {
    stubMailbox({ mode: "read", body: "Hello" });
    Object.assign(Office.context.mailbox.item, {
      displayReplyForm: () => { throw new Error("Not supported on mobile"); },
    });
    expect(await openReplyForm("Agreed.")).toMatchObject({ ok: false, reason: "failed" });

    Object.assign(Office.context.mailbox.item, { displayReplyForm: undefined, subject: "Read item" });
    expect(await openReplyForm("Agreed.")).toMatchObject({ ok: false, reason: "unsupported" });
  });
});
