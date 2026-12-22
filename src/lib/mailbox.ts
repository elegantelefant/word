// ABOUTME: The only Outlook boundary: reads the open message, attachments, shared-mailbox info, and replies.
// ABOUTME: Turns Office.context.mailbox callbacks into promises; synthesizes CRLF-safe .eml files and enforces 25 MB / 30 KB limits.

import type { TextHost } from "@/store/host";
import { MAX_REPLY_HTML_BYTES, renderReplyHtml, replyHtml } from "./reply-html";

/** Hard ceiling for reading Outlook attachments into memory and uploading to Elefant (25 MB). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_MIME = "application/pdf";

interface AsyncResult<T> {
  status: string;
  value: T;
  error?: { message: string; name?: string; code?: number };
}
type Done<T> = (result: AsyncResult<T>) => void;
type Property<T> = T | { getAsync: (done: Done<T>) => void };
interface Address {
  displayName?: string;
  emailAddress: string;
}

interface RawAttachment {
  id?: string;
  name?: string;
  contentType?: string;
  size?: number;
  isInline?: boolean;
  attachmentType?: string;
}

interface RawAttachmentContent {
  content?: string;
  format?: string;
}

interface RawSharedProperties {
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
  displayReplyForm?: unknown;
  getAttachmentContentAsync?: (attachmentId: string, done: Done<RawAttachmentContent>) => void;
  getSharedPropertiesAsync?: (done: Done<RawSharedProperties>) => void;
  attachments?: RawAttachment[];
  subject?: Property<string>;
  from?: Property<Address>;
  to?: Property<Address[]>;
  cc?: Property<Address[]>;
  dateTimeCreated?: Date;
  internetMessageId?: string;
}

interface Mailbox {
  item?: MailItem;
  addHandlerAsync?: (event: string, handler: () => void) => void;
  removeHandlerAsync?: (event: string, options: { handler: () => void }) => void;
}

export interface MailboxAttachment {
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline: boolean;
  attachmentType: string;
  analysable: boolean;
  tooLarge: boolean;
}

export type AttachmentContentResult =
  | { kind: "bytes"; bytes: Uint8Array }
  | { kind: "cloud-url"; url: string }
  | { kind: "too-large"; sizeBytes: number; maxBytes: number }
  | { kind: "unsupported-host"; message: string }
  | { kind: "unsupported-format"; format: string };

export interface SharedMailboxInfo {
  isShared: boolean;
  owner?: string;
}

export type DisplayReplyResult =
  | { status: "opened" }
  | { status: "too-large"; bytes: number; maxBytes: number }
  | { status: "unavailable"; reason: string };

export interface Rfc5322Input {
  subject?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  date?: Date | string;
  messageId?: string;
  body: string;
}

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

function formatAddress(address: Address): string {
  return address.displayName ? `${address.displayName} <${address.emailAddress}>` : address.emailAddress;
}

function isAnalysableFile(name: string, contentType: string): boolean {
  const lowerName = name.toLowerCase();
  const lowerType = contentType.toLowerCase();
  return (
    lowerName.endsWith(".docx") ||
    lowerName.endsWith(".pdf") ||
    lowerType === DOCX_MIME ||
    lowerType === PDF_MIME
  );
}

function normalizeAttachmentType(raw: string | undefined): string {
  const lower = (raw ?? "file").toLowerCase();
  if (lower === "cloud") return "cloud";
  if (lower === "item") return "item";
  return "file";
}

/** True when Outlook exposes Mailbox 1.8 getAttachmentContentAsync on the open item. */
export function canReadAttachments(): boolean {
  return typeof item()?.getAttachmentContentAsync === "function";
}

/** Lists non-inline attachments on the open Outlook item, marking analysable (.docx/.pdf) and >25 MB files. */
export function listAttachments(): MailboxAttachment[] {
  const raw = item()?.attachments;
  if (!Array.isArray(raw)) return [];
  const results: MailboxAttachment[] = [];
  for (const entry of raw) {
    if (!entry || entry.isInline === true) continue;
    const id = typeof entry.id === "string" ? entry.id : "";
    const name = typeof entry.name === "string" ? entry.name : "";
    if (!id || !name) continue;
    const contentType = typeof entry.contentType === "string" ? entry.contentType : "";
    const size = typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size >= 0 ? entry.size : 0;
    const attachmentType = normalizeAttachmentType(entry.attachmentType);
    const analysable = attachmentType === "file" && isAnalysableFile(name, contentType);
    results.push({
      id,
      name,
      contentType,
      size,
      isInline: false,
      attachmentType,
      analysable,
      tooLarge: size > MAX_ATTACHMENT_BYTES,
    });
  }
  return results;
}

function estimateBase64ByteLength(cleaned: string): number {
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

function decodeBase64(cleaned: string): Uint8Array {
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Reads an attachment via Mailbox 1.8 getAttachmentContentAsync.
 * Enforces the 25 MB cap pre-flight and post-decode, and returns cloud Url attachments without ever calling fetch().
 */
export async function readAttachmentContent(
  attachmentId: string,
  expectedSizeBytes?: number,
  maxBytes: number = MAX_ATTACHMENT_BYTES,
): Promise<AttachmentContentResult> {
  if (
    expectedSizeBytes !== undefined &&
    Number.isFinite(expectedSizeBytes) &&
    expectedSizeBytes > maxBytes
  ) {
    return { kind: "too-large", sizeBytes: expectedSizeBytes, maxBytes };
  }

  const current = item();
  if (!current?.getAttachmentContentAsync) {
    return {
      kind: "unsupported-host",
      message: "Reading attachments requires a newer version of Outlook (Mailbox 1.8).",
    };
  }

  const raw = await call<RawAttachmentContent>((done) => current.getAttachmentContentAsync!(attachmentId, done));
  const format = String(raw?.format ?? "").toLowerCase();
  const content = typeof raw?.content === "string" ? raw.content : "";

  const enums = typeof Office !== "undefined"
    ? (Office as unknown as { MailboxEnums?: { AttachmentContentFormat?: { Base64?: string; Url?: string } } }).MailboxEnums?.AttachmentContentFormat
    : undefined;
  const urlFormat = (enums?.Url ?? "url").toLowerCase();
  const base64Format = (enums?.Base64 ?? "base64").toLowerCase();

  if (format === urlFormat || format === "url") {
    return { kind: "cloud-url", url: content };
  }

  if (format === base64Format || format === "base64") {
    const cleaned = /\s/.test(content) ? content.replace(/\s+/g, "") : content;
    const estimated = estimateBase64ByteLength(cleaned);
    if (estimated > maxBytes) {
      return { kind: "too-large", sizeBytes: estimated, maxBytes };
    }
    const bytes = decodeBase64(cleaned);
    if (bytes.byteLength > maxBytes) {
      return { kind: "too-large", sizeBytes: bytes.byteLength, maxBytes };
    }
    return { kind: "bytes", bytes };
  }

  return { kind: "unsupported-format", format: raw?.format ?? "unknown" };
}

/** Detects whether the open Outlook message lives in a shared/delegated mailbox. */
export async function getSharedMailboxInfo(): Promise<SharedMailboxInfo> {
  const current = item();
  if (!current?.getSharedPropertiesAsync) return { isShared: false };
  try {
    const props = await call<RawSharedProperties>((done) => current.getSharedPropertiesAsync!(done));
    const owner = (props?.owner || props?.targetMailbox || "").trim();
    if (owner) return { isShared: true, owner };
    return { isShared: false };
  } catch {
    // Outlook rejects getSharedPropertiesAsync on personal mailboxes.
    return { isShared: false };
  }
}

/** Strips CR, LF, and NUL from RFC-5322 header values to prevent header injection. */
export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\u0000]+/g, " ").trim();
}

/** Produces a filesystem-safe .eml filename from an email subject. */
export function buildEmlFilename(subject?: string): string {
  const cleaned = sanitizeHeaderValue(subject ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const withoutExt = cleaned.replace(/\.eml$/i, "").trim();
  const base = (withoutExt || "email").slice(0, 80).trim() || "email";
  return `${base}.eml`;
}

/** Formats an RFC-5322 message string with strictly CRLF-stripped headers. */
export function formatRfc5322Eml(input: Rfc5322Input): string {
  const headers: string[] = [];
  const from = input.from ? sanitizeHeaderValue(input.from) : "";
  const to = (input.to ?? []).map(sanitizeHeaderValue).filter(Boolean);
  const cc = (input.cc ?? []).map(sanitizeHeaderValue).filter(Boolean);
  const subject = sanitizeHeaderValue(input.subject ?? "") || "(No subject)";
  const messageId = input.messageId ? sanitizeHeaderValue(input.messageId) : "";

  let dateValue: string;
  if (input.date instanceof Date && Number.isFinite(input.date.getTime())) {
    dateValue = input.date.toUTCString();
  } else if (typeof input.date === "string" && input.date.trim()) {
    dateValue = sanitizeHeaderValue(input.date);
  } else {
    dateValue = new Date().toUTCString();
  }

  if (from) headers.push(`From: ${from}`);
  if (to.length > 0) headers.push(`To: ${to.join(", ")}`);
  if (cc.length > 0) headers.push(`Cc: ${cc.join(", ")}`);
  headers.push(`Subject: ${subject}`);
  headers.push(`Date: ${sanitizeHeaderValue(dateValue)}`);
  if (messageId) headers.push(`Message-ID: ${messageId}`);
  headers.push("MIME-Version: 1.0");
  headers.push('Content-Type: text/plain; charset="UTF-8"');
  headers.push("Content-Transfer-Encoding: 8bit");

  const normalizedBody = input.body.replace(/\r\n|\r|\n/g, "\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${normalizedBody}`;
}

/** Encodes a synthesized RFC-5322 .eml message as UTF-8 bytes. */
export function buildRfc5322Eml(input: Rfc5322Input): Uint8Array {
  return new TextEncoder().encode(formatRfc5322Eml(input));
}

/** Reads the open Outlook message and synthesizes a CRLF-safe RFC-5322 .eml payload. */
export async function buildCurrentMessageEml(): Promise<{ filename: string; bytes: Uint8Array; subject: string }> {
  const current = item();
  if (!current) throw new Error("Open Elefant from an email in Outlook.");
  const body = await call<string>((done) => current.body.getAsync(Office.CoercionType.Text, done));
  const [subject, from, to, cc] = await Promise.all([
    readProperty(current.subject),
    readProperty(current.from),
    readProperty(current.to),
    readProperty(current.cc),
  ]);
  const bytes = buildRfc5322Eml({
    subject,
    from: from ? formatAddress(from) : undefined,
    to: to?.map(formatAddress),
    cc: cc?.map(formatAddress),
    date: current.dateTimeCreated,
    messageId: current.internetMessageId,
    body,
  });
  return {
    filename: buildEmlFilename(subject),
    bytes,
    subject: sanitizeHeaderValue(subject ?? ""),
  };
}

/**
 * Opens an Outlook read-mode reply window with sanitized HTML capped at <= 30,000 UTF-8 bytes.
 * Returns a structured fallback status when over the size limit or when displayReplyForm is unavailable/throws.
 */
export function openReplyForm(markdown: string): DisplayReplyResult {
  const rendered = renderReplyHtml(markdown, MAX_REPLY_HTML_BYTES);
  if (rendered.exceedsLimit) {
    return { status: "too-large", bytes: rendered.bytes, maxBytes: MAX_REPLY_HTML_BYTES };
  }
  const current = item();
  if (!current || typeof current.displayReplyForm !== "function") {
    return { status: "unavailable", reason: "Outlook could not open a reply window for this message." };
  }
  try {
    (current.displayReplyForm as (formData: { htmlBody: string }) => void)({ htmlBody: rendered.html });
    return { status: "opened" };
  } catch (err) {
    return {
      status: "unavailable",
      reason: err instanceof Error ? err.message : "Outlook could not open a reply window.",
    };
  }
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
    const content = coercionType === Office.CoercionType.Html ? replyHtml(text) : text;
    await call<void>((done) => body.setSelectedDataAsync(content, { coercionType }, done));
  },
};
