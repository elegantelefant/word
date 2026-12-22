// ABOUTME: The only Outlook boundary: reads messages, attachments (Mailbox 1.8), CRLF-safe .eml, and reply forms.
// ABOUTME: Turns Office.context.mailbox callbacks into promises; the text host the shared panels use in Outlook.

import type { TextHost } from "@/store/host";
import { MAX_REPLY_HTML_BYTES, markdownToSafeHtml, renderReplyHtml } from "./reply-html";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

interface AsyncResult<T> {
  status: string;
  value: T;
  error?: { message: string; name?: string; code?: number };
}
type Done<T> = (result: AsyncResult<T>) => void;
type Property<T> = T | { getAsync: (done: Done<T>) => void };
export interface MailAddress {
  displayName?: string;
  emailAddress: string;
}

interface RawAttachmentDetails {
  id: string;
  name: string;
  size?: number;
  contentType?: string;
  attachmentType?: string;
  isInline?: boolean;
}

interface AttachmentContent {
  content: string;
  format: string;
}

interface SharedProperties {
  owner?: string;
  targetMailbox?: string;
}

interface MailItem {
  body: {
    getTypeAsync?: (done: Done<string>) => void;
    getAsync: (coercion: string, done: Done<string>) => void;
    setSelectedDataAsync: (text: string, options: { coercionType: string }, done: Done<void>) => void;
  };
  getSelectedDataAsync?: (coercion: string, done: Done<{ data: string; sourceProperty?: string }>) => void;
  displayReplyForm?: (formData: string | { htmlBody: string }) => void;
  displayReplyFormAsync?: (formData: string | { htmlBody: string }, done: Done<void>) => void;
  attachments?: RawAttachmentDetails[];
  getAttachmentContentAsync?: (attachmentId: string, done: Done<AttachmentContent>) => void;
  getSharedPropertiesAsync?: (done: Done<SharedProperties>) => void;
  subject?: Property<string>;
  from?: Property<MailAddress>;
  to?: Property<MailAddress[]>;
  cc?: Property<MailAddress[]>;
  dateTimeCreated?: Date;
  internetMessageId?: string;
}

interface Mailbox {
  item?: MailItem;
  userProfile?: { emailAddress?: string };
  addHandlerAsync?: (event: string, handler: () => void) => void;
  removeHandlerAsync?: (event: string, options: { handler: () => void }) => void;
}

export interface MailAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
  attachmentType: string;
  tooLarge: boolean;
}

export type ReadAttachmentResult =
  | { kind: "bytes"; name: string; contentType: string; bytes: Uint8Array }
  | { kind: "url"; name: string; url: string };

export interface EmlInput {
  subject?: string;
  from?: MailAddress;
  to?: MailAddress[];
  cc?: MailAddress[];
  date?: Date;
  messageId?: string;
  body: string;
}

export type OpenReplyFormResult =
  | { ok: true; html: string; byteLength: number }
  | { ok: false; reason: "too_large" | "unsupported" | "failed"; message: string };

const mailbox = (): Mailbox | undefined =>
  typeof Office === "undefined" ? undefined : (Office.context as unknown as { mailbox?: Mailbox } | undefined)?.mailbox;
const item = (): MailItem | undefined => mailbox()?.item;

function call<T>(start: (done: Done<T>) => void): Promise<T> {
  return new Promise((resolve, reject) =>
    start((result) =>
      result.status === Office.AsyncResultStatus.Failed
        ? reject(Object.assign(new Error(result.error?.message ?? "Outlook could not read the message"), result.error))
        : resolve(result.value),
    ),
  );
}

export function isMailboxReady(): boolean {
  return !!item();
}

// Read items have a string subject; compose items expose writable body methods.
export function isComposing(): boolean {
  const current = item();
  return !!current && typeof current.subject !== "string" &&
    typeof current.displayReplyForm !== "function" && typeof current.body?.setSelectedDataAsync === "function";
}

/** Pinned panes outlive the open item. Return the matching listener cleanup. */
export function onItemChanged(handler: () => void): () => void {
  const current = mailbox();
  const event = typeof Office === "undefined" ? undefined : Office.EventType?.ItemChanged;
  if (!current?.addHandlerAsync || !event) return () => {};
  current.addHandlerAsync(event, handler);
  return () => current.removeHandlerAsync?.(event, { handler });
}

async function readProperty<T>(property: Property<T> | undefined): Promise<T | undefined> {
  if (property && typeof property === "object" && "getAsync" in property && typeof property.getAsync === "function") {
    return call<T>((done) => property.getAsync(done));
  }
  return property as T | undefined;
}

function formatAddress(address: MailAddress): string {
  return address.displayName ? `${address.displayName} <${address.emailAddress}>` : address.emailAddress;
}

async function readBody(): Promise<string> {
  const current = item();
  const body = await call<string>((done) => current!.body.getAsync(Office.CoercionType.Text, done));
  // Metadata alone must not turn an empty message into a review request.
  if (!body.trim()) return "";
  const [subject, from, to] = await Promise.all([
    readProperty(current?.subject), readProperty(current?.from), readProperty(current?.to),
  ]);
  const date = current?.dateTimeCreated;
  const metadata = [
    subject ? `Subject: ${subject}` : "",
    from ? `From: ${formatAddress(from)}` : "",
    to?.length ? `To: ${to.map(formatAddress).join(", ")}` : "",
    date && Number.isFinite(date.getTime()) ? `Date: ${date.toISOString()}` : "",
  ].filter(Boolean);
  return metadata.length ? `${metadata.join("\n")}\n\n${body}` : body;
}

function inferContentType(name: string, reported?: string): string {
  const cleaned = reported?.trim();
  if (cleaned) return cleaned;
  const lower = name.toLowerCase();
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".eml")) return "message/rfc822";
  if (lower.endsWith(".doc")) return "application/msword";
  return "application/octet-stream";
}

function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  const clean = rawBase64.replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.floor((clean.length * 3) / 4) - padding;
  if (estimatedBytes > MAX_ATTACHMENT_BYTES) {
    throw new Error("This attachment exceeds the 25 MB limit.");
  }
  const binary = atob(clean);
  if (binary.length > MAX_ATTACHMENT_BYTES) {
    throw new Error("This attachment exceeds the 25 MB limit.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** True when the Outlook host supports Mailbox 1.8 getAttachmentContentAsync. */
export function supportsAttachmentContent(): boolean {
  const current = item();
  if (!current || typeof current.getAttachmentContentAsync !== "function") return false;
  const requirements = typeof Office === "undefined"
    ? undefined
    : (Office.context as unknown as { requirements?: { isSetSupported?: (set: string, version: string) => boolean } } | undefined)?.requirements;
  if (requirements && typeof requirements.isSetSupported === "function") {
    return requirements.isSetSupported("Mailbox", "1.8");
  }
  return true;
}

/** Lists non-inline attachments on the open read message, flagging items over the 25 MB cap. */
export function listAttachments(): MailAttachment[] {
  const raw = item()?.attachments;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((attachment) => attachment && attachment.isInline !== true)
    .map((attachment) => {
      const size = typeof attachment.size === "number" && Number.isFinite(attachment.size) ? attachment.size : 0;
      return {
        id: attachment.id,
        name: attachment.name || "attachment",
        size,
        contentType: inferContentType(attachment.name || "", attachment.contentType),
        attachmentType: attachment.attachmentType || "file",
        tooLarge: size > MAX_ATTACHMENT_BYTES,
      };
    });
}

/**
 * Reads an attachment via Mailbox 1.8 getAttachmentContentAsync.
 * Enforces the 25 MB cap before and after decoding, and returns Url cloud attachments without calling fetch().
 */
export async function readAttachmentContent(attachment: MailAttachment): Promise<ReadAttachmentResult> {
  if (!supportsAttachmentContent()) {
    throw new Error("Reading attachments requires Outlook Mailbox 1.8 or newer.");
  }
  if (attachment.size > MAX_ATTACHMENT_BYTES || attachment.tooLarge) {
    throw new Error("This attachment exceeds the 25 MB limit.");
  }
  const current = item()!;
  const content = await call<AttachmentContent>((done) => current.getAttachmentContentAsync!(attachment.id, done));
  const format = (content.format || "").toLowerCase();

  if (format === "url") {
    // Never fetch cloud attachment URLs from the add-in (CSP / SSRF / credential boundary).
    return { kind: "url", name: attachment.name, url: content.content };
  }

  if (format === "base64") {
    const bytes = decodeBase64ToBytes(content.content);
    return {
      kind: "bytes",
      name: attachment.name,
      contentType: attachment.contentType || inferContentType(attachment.name),
      bytes,
    };
  }

  if (format === "eml" || format === "icalendar") {
    const bytes = new TextEncoder().encode(content.content);
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error("This attachment exceeds the 25 MB limit.");
    }
    const isEml = format === "eml";
    const name = isEml && !attachment.name.toLowerCase().endsWith(".eml")
      ? `${attachment.name}.eml`
      : attachment.name;
    return {
      kind: "bytes",
      name,
      contentType: isEml ? "message/rfc822" : "text/calendar",
      bytes,
    };
  }

  throw new Error(`Unsupported attachment format: ${content.format || "unknown"}.`);
}

/** Strips CR, LF, NUL, and other control chars from an RFC-5322 header value to prevent header injection. */
export function sanitizeHeaderValue(value: string): string {
  return value
    .replace(/[\r\n\u0000]+/g, " ")
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatSafeHeaderAddress(address: MailAddress): string {
  const email = sanitizeHeaderValue(address.emailAddress);
  const displayName = address.displayName ? sanitizeHeaderValue(address.displayName) : "";
  if (!displayName) return email;
  const safeName = /["(),.:;<>@\\]/.test(displayName)
    ? `"${displayName.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    : displayName;
  return `${safeName} <${email}>`;
}

/** Builds a CRLF-safe RFC-5322 .eml message string with CRLF-normalized body lines. */
export function buildRfc5322Eml(input: EmlInput): string {
  const headers: string[] = [];
  if (input.from?.emailAddress) {
    headers.push(`From: ${formatSafeHeaderAddress(input.from)}`);
  }
  if (input.to?.length) {
    const toList = input.to.filter((a) => a.emailAddress).map(formatSafeHeaderAddress).join(", ");
    if (toList) headers.push(`To: ${toList}`);
  }
  if (input.cc?.length) {
    const ccList = input.cc.filter((a) => a.emailAddress).map(formatSafeHeaderAddress).join(", ");
    if (ccList) headers.push(`Cc: ${ccList}`);
  }
  if (input.date && Number.isFinite(input.date.getTime())) {
    headers.push(`Date: ${sanitizeHeaderValue(input.date.toUTCString())}`);
  }
  const safeSubject = sanitizeHeaderValue(input.subject ?? "") || "(No subject)";
  headers.push(`Subject: ${safeSubject}`);
  if (input.messageId) {
    const safeId = sanitizeHeaderValue(input.messageId);
    if (safeId) headers.push(`Message-ID: ${safeId}`);
  }
  headers.push("MIME-Version: 1.0");
  headers.push('Content-Type: text/plain; charset="utf-8"');
  headers.push("Content-Transfer-Encoding: 8bit");

  const normalizedBody = input.body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${normalizedBody}`;
}

export function buildEmlFilename(subject?: string): string {
  const base = sanitizeHeaderValue(subject ?? "")
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/\.+$/, "")
    .trim();
  return `${base || "email"}.eml`;
}

/** Reads the open Outlook message into a CRLF-safe RFC-5322 .eml payload without duplicating metadata. */
export async function readCurrentEmailEml(): Promise<{ filename: string; content: string; bytes: Uint8Array }> {
  const current = item();
  if (!current) throw new Error("Open Elefant from an email in Outlook.");

  const [body, subject, from, to, cc] = await Promise.all([
    call<string>((done) => current.body.getAsync(Office.CoercionType.Text, done)),
    readProperty(current.subject),
    readProperty(current.from),
    readProperty(current.to),
    readProperty(current.cc),
  ]);

  const content = buildRfc5322Eml({
    subject,
    from,
    to,
    cc,
    date: current.dateTimeCreated,
    messageId: current.internetMessageId,
    body,
  });
  return {
    filename: buildEmlFilename(subject),
    content,
    bytes: new TextEncoder().encode(content),
  };
}

/** Detects whether the open item belongs to a shared/delegate mailbox via Mailbox 1.8 getSharedPropertiesAsync. */
export async function getSharedMailboxInfo(): Promise<{ isShared: boolean; owner?: string }> {
  const current = item();
  if (!current || typeof current.getSharedPropertiesAsync !== "function") {
    return { isShared: false };
  }
  try {
    const props = await call<SharedProperties>((done) => current.getSharedPropertiesAsync!(done));
    const owner = props?.owner?.trim();
    if (!owner) return { isShared: false };
    const userEmail = mailbox()?.userProfile?.emailAddress?.trim().toLowerCase();
    if (userEmail && owner.toLowerCase() === userEmail) {
      return { isShared: false };
    }
    return { isShared: true, owner };
  } catch {
    return { isShared: false };
  }
}

/** Sanitizes a reply to <=30,000 UTF-8 bytes and opens Outlook's reply form, returning a fallback reason otherwise. */
export async function openReplyForm(markdown: string): Promise<OpenReplyFormResult> {
  const rendered = renderReplyHtml(markdown, MAX_REPLY_HTML_BYTES);
  if (rendered.truncated) {
    return {
      ok: false,
      reason: "too_large",
      message: "This reply is over 30 KB for Outlook's reply window.",
    };
  }

  const current = item();
  if (!current || (typeof current.displayReplyFormAsync !== "function" && typeof current.displayReplyForm !== "function")) {
    return {
      ok: false,
      reason: "unsupported",
      message: "Couldn't open Outlook's reply window.",
    };
  }

  try {
    if (typeof current.displayReplyFormAsync === "function") {
      await call<void>((done) => current.displayReplyFormAsync!({ htmlBody: rendered.html }, done));
    } else {
      current.displayReplyForm!({ htmlBody: rendered.html });
    }
    return { ok: true, html: rendered.html, byteLength: rendered.byteLength };
  } catch {
    return {
      ok: false,
      reason: "failed",
      message: "Couldn't open Outlook's reply window.",
    };
  }
}

export const MAIL_HOST: TextHost = {
  noun: "message",
  ready: isMailboxReady,
  selection: async () => {
    const current = item();
    if (!current?.getSelectedDataAsync) return "";
    try {
      const selected = await call<{ data: string; sourceProperty?: string }>((done) => current.getSelectedDataAsync!(Office.CoercionType.Text, done));
      // Only body selections can provide drafting or citation context.
      return selected.sourceProperty === "body" ? selected.data : "";
    } catch (error) {
      // Outlook can reject both synchronously and through its callback in compose mode.
      if (error && typeof error === "object" &&
        (("name" in error && error.name === "InvalidSelection") || ("code" in error && error.code === 9024))) return "";
      throw error;
    }
  },
  body: readBody,
  insert: async (text) => {
    const body = item()!.body;
    const coercionType = body.getTypeAsync
      ? await call<string>((done) => body.getTypeAsync!(done))
      : Office.CoercionType.Text;
    const content = coercionType === Office.CoercionType.Html ? markdownToSafeHtml(text) : text;
    await call<void>((done) => body.setSelectedDataAsync(content, { coercionType }, done));
  },
};
