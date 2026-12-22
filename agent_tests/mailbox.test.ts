// ABOUTME: Tests the Outlook boundary (lib/mailbox): reading the open message and inserting into a draft.
// ABOUTME: Only Office.context.mailbox is replaced, by agent_tests/mailbox-stub.

import { describe, it, expect, afterEach, vi } from "vitest";
import {
  MAIL_HOST,
  MAX_ATTACHMENT_BYTES,
  buildCurrentMessageEml,
  buildEmlFilename,
  canReadAttachments,
  formatRfc5322Eml,
  getSharedMailboxInfo,
  isComposing,
  isMailboxReady,
  listAttachments,
  onItemChanged,
  openReplyForm,
  readAttachmentContent,
  sanitizeHeaderValue,
} from "@/lib/mailbox";
import { MAX_REPLY_HTML_BYTES } from "@/lib/reply-html";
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

describe("Outlook attachments, .eml synthesis, shared mailbox & displayReplyForm (#168)", () => {
  it("lists non-inline attachments, filters isInline, and classifies .docx/.pdf, cloud, and >25 MB", () => {
    stubMailbox({ mode: "read", body: "Attached." });
    Object.assign(Office.context.mailbox.item, {
      attachments: [
        { id: "a1", name: "NDA.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 12_000, isInline: false, attachmentType: "file" },
        { id: "a2", name: "Exhibit.PDF", contentType: "application/pdf", size: MAX_ATTACHMENT_BYTES, isInline: false, attachmentType: "file" },
        { id: "a3", name: "Huge.pdf", contentType: "application/pdf", size: MAX_ATTACHMENT_BYTES + 1, isInline: false, attachmentType: "file" },
        { id: "a4", name: "sig.png", contentType: "image/png", size: 500, isInline: true, attachmentType: "file" },
        { id: "a5", name: "Sheet.xlsx", contentType: "application/vnd.ms-excel", size: 4_000, isInline: false, attachmentType: "file" },
        { id: "a6", name: "SharePointDoc.docx", contentType: "application/octet-stream", size: 1_000, isInline: false, attachmentType: "cloud" },
      ],
    });

    const list = listAttachments();
    expect(list.map((a) => a.id)).toEqual(["a1", "a2", "a3", "a5", "a6"]);
    expect(list[0]).toMatchObject({ analysable: true, tooLarge: false, attachmentType: "file" });
    expect(list[1]).toMatchObject({ analysable: true, tooLarge: false, attachmentType: "file" });
    expect(list[2]).toMatchObject({ analysable: true, tooLarge: true, attachmentType: "file" });
    expect(list[3]).toMatchObject({ analysable: false, tooLarge: false, attachmentType: "file" });
    expect(list[4]).toMatchObject({ analysable: false, tooLarge: false, attachmentType: "cloud" });
  });

  it("reads base64 attachments via Mailbox 1.8 getAttachmentContentAsync", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const getAttachmentContentAsync = vi.fn((_id: string, done: (r: unknown) => void) =>
      done({ status: "succeeded", value: { format: "base64", content: btoa("PDF-BYTES") } }),
    );
    Object.assign(Office.context.mailbox.item, { getAttachmentContentAsync });
    expect(canReadAttachments()).toBe(true);

    const res = await readAttachmentContent("a1", 9);
    expect(res.kind).toBe("bytes");
    if (res.kind === "bytes") {
      expect(new TextDecoder().decode(res.bytes)).toBe("PDF-BYTES");
    }
    expect(getAttachmentContentAsync).toHaveBeenCalledWith("a1", expect.any(Function));
  });

  it("enforces the 25 MB pre-flight cap without calling getAttachmentContentAsync", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const getAttachmentContentAsync = vi.fn();
    Object.assign(Office.context.mailbox.item, { getAttachmentContentAsync });

    const res = await readAttachmentContent("big", MAX_ATTACHMENT_BYTES + 1);
    expect(res).toEqual({
      kind: "too-large",
      sizeBytes: MAX_ATTACHMENT_BYTES + 1,
      maxBytes: MAX_ATTACHMENT_BYTES,
    });
    expect(getAttachmentContentAsync).not.toHaveBeenCalled();
  });

  it("enforces the byte cap on base64 payload even when expectedSizeBytes is underreported", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const payload = btoa("X".repeat(2048));
    Object.assign(Office.context.mailbox.item, {
      getAttachmentContentAsync: (_id: string, done: (r: unknown) => void) =>
        done({ status: "succeeded", value: { format: "base64", content: payload } }),
    });

    const res = await readAttachmentContent("sneaky", 100, 1024);
    expect(res).toEqual({ kind: "too-large", sizeBytes: 2048, maxBytes: 1024 });
  });

  it("handles AttachmentContentFormat.Url cloud links gracefully without ever calling fetch()", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    Object.assign(Office, { MailboxEnums: { AttachmentContentFormat: { Base64: "base64", Url: "url" } } });
    Object.assign(Office.context.mailbox.item, {
      getAttachmentContentAsync: (_id: string, done: (r: unknown) => void) =>
        done({ status: "succeeded", value: { format: "url", content: "https://contoso.sharepoint.com/doc.docx" } }),
    });

    const res = await readAttachmentContent("cloud-1", 1024);
    expect(res).toEqual({ kind: "cloud-url", url: "https://contoso.sharepoint.com/doc.docx" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports unsupported-host when getAttachmentContentAsync is unavailable", async () => {
    stubMailbox({ mode: "read", body: "Attached." });
    expect(canReadAttachments()).toBe(false);
    const res = await readAttachmentContent("a1", 100);
    expect(res.kind).toBe("unsupported-host");
  });

  it("detects shared mailboxes and degrades cleanly on personal mailboxes", async () => {
    stubMailbox({ mode: "read", body: "Hi" });
    await expect(getSharedMailboxInfo()).resolves.toEqual({ isShared: false });

    Object.assign(Office.context.mailbox.item, {
      getSharedPropertiesAsync: (done: (r: unknown) => void) =>
        done({ status: "succeeded", value: { owner: "legal-inbox@firm.com" } }),
    });
    await expect(getSharedMailboxInfo()).resolves.toEqual({ isShared: true, owner: "legal-inbox@firm.com" });

    Object.assign(Office.context.mailbox.item, {
      getSharedPropertiesAsync: (done: (r: unknown) => void) =>
        done({ status: "failed", error: { message: "Not a shared item" } }),
    });
    await expect(getSharedMailboxInfo()).resolves.toEqual({ isShared: false });
  });

  it("strips CRLF and NUL from RFC-5322 headers to prevent header injection", async () => {
    expect(sanitizeHeaderValue("NDA\r\nBcc: attacker@evil.com\nX-Evil: 1\u0000")).toBe("NDA Bcc: attacker@evil.com X-Evil: 1");
    expect(buildEmlFilename('Re: Q4 / NDA: "Final"?\r\nInjected')).toBe("Re Q4 NDA Final Injected.eml");
    expect(buildEmlFilename("   ")).toBe("email.eml");

    const eml = formatRfc5322Eml({
      subject: "NDA\r\nBcc: evil@example.com",
      from: "Alice\r\nX-Inject: 1 <alice@example.com>",
      to: ["Bob <bob@example.com>\nCc: evil@example.com"],
      date: new Date("2026-12-22T10:00:00Z"),
      body: "Line 1\nLine 2",
    });

    const [headerBlock, bodyBlock] = eml.split("\r\n\r\n");
    const headerLines = headerBlock!.split("\r\n");
    // No injected Bcc:, Cc:, or X-Inject: headers exist!
    expect(headerLines.some((line) => /^(Bcc|Cc|X-Inject):/i.test(line))).toBe(false);
    expect(headerLines.find((line) => line.startsWith("Subject:"))).toBe("Subject: NDA Bcc: evil@example.com");
    expect(headerLines).toContain("MIME-Version: 1.0");
    expect(headerLines).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(bodyBlock).toBe("Line 1\r\nLine 2");

    stubMailbox({ mode: "read", body: "Please sign." });
    Object.assign(Office.context.mailbox.item, {
      subject: "NDA\r\nBcc: bad@evil.com",
      from: { displayName: "Acme", emailAddress: "acme@example.com" },
      to: [{ emailAddress: "counsel@example.com" }],
      dateTimeCreated: new Date("2026-12-22T10:00:00Z"),
    });
    const built = await buildCurrentMessageEml();
    expect(built.filename).toBe("NDA Bcc bad@evil.com.eml");
    const decoded = new TextDecoder().decode(built.bytes);
    expect(decoded.split("\r\n\r\n")[0]).not.toMatch(/\r\nBcc:/i);
  });

  it("opens displayReplyForm with sanitized HTML when <= 30,000 UTF-8 bytes and rejects oversized replies", () => {
    stubMailbox({ mode: "read", body: "Hi" });
    const displayReplyForm = vi.fn();
    Object.assign(Office.context.mailbox.item, { displayReplyForm });

    const ok = openReplyForm('Thanks **very much**.\n<script>alert(1)</script>');
    expect(ok).toEqual({ status: "opened" });
    expect(displayReplyForm).toHaveBeenCalledTimes(1);
    const sentHtml = displayReplyForm.mock.calls[0]?.[0]?.htmlBody as string;
    const div = document.createElement("div");
    div.innerHTML = sentHtml;
    expect(div.querySelector("script")).toBeNull();
    expect(div.querySelector("strong")).toHaveTextContent("very much");

    displayReplyForm.mockClear();
    const oversized = openReplyForm("a".repeat(MAX_REPLY_HTML_BYTES));
    expect(oversized.status).toBe("too-large");
    expect(displayReplyForm).not.toHaveBeenCalled();

    displayReplyForm.mockImplementationOnce(() => {
      throw new Error("Reply form blocked");
    });
    const failed = openReplyForm("Short reply");
    expect(failed).toEqual({ status: "unavailable", reason: "Reply form blocked" });
  });
});
