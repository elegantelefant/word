// ABOUTME: The only Outlook boundary: reads the open message and inserts text into a draft.
// ABOUTME: Turns Office.context.mailbox callbacks into promises; the text host the shared panels use in Outlook.

import type { TextHost } from "@/store/host";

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

interface MailItem {
  body: {
    getTypeAsync?: (done: Done<string>) => void;
    getAsync: (coercion: string, done: Done<string>) => void;
    setSelectedDataAsync: (text: string, options: { coercionType: string }, done: Done<void>) => void;
  };
  getSelectedDataAsync?: (coercion: string, done: Done<{ data: string; sourceProperty?: string }>) => void;
  displayReplyForm?: unknown;
  subject?: Property<string>;
  from?: Property<Address>;
  to?: Property<Address[]>;
  dateTimeCreated?: Date;
}

interface Mailbox {
  item?: MailItem;
  addHandlerAsync?: (event: string, handler: () => void) => void;
  removeHandlerAsync?: (event: string, options: { handler: () => void }) => void;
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

/** Render the Markdown used in replies, building only safe elements and text nodes.
 * Raw HTML stays literal; images never load and links allow only web/mail addresses.
 */
function replyHtml(markdown: string): string {
  function inline(parent: HTMLElement, text: string) {
    const tokens = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|\*([^*\n]+)\*|_([^_\n]+)_|(!?)\[([^\]]+)\]\(([^\s)]+)\)/g;
    let offset = 0;
    for (const match of text.matchAll(tokens)) {
      parent.append(document.createTextNode(text.slice(offset, match.index)));
      const [, code, bold, boldAlt, emphasis, emphasisAlt, image, label, href = ""] = match;
      if (label !== undefined) {
        if (!image && /^(https?:\/\/|mailto:)/i.test(href)) {
          const link = document.createElement("a");
          link.setAttribute("href", href);
          link.textContent = label;
          parent.append(link);
        } else parent.append(document.createTextNode(label));
      } else {
        const element = document.createElement(code !== undefined ? "code" : bold !== undefined || boldAlt !== undefined ? "strong" : "em");
        element.textContent = code ?? bold ?? boldAlt ?? emphasis ?? emphasisAlt ?? "";
        parent.append(element);
      }
      offset = match.index + match[0].length;
    }
    parent.append(document.createTextNode(text.slice(offset)));
  }

  const root = document.createElement("div");
  const blocks: { paragraph: HTMLElement | null; list: HTMLElement | null } = { paragraph: null, list: null };
  let code: HTMLElement | null = null;
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      blocks.paragraph = null;
      blocks.list = null;
      if (code) code = null;
      else {
        const pre = document.createElement("pre");
        code = document.createElement("code");
        pre.append(code);
        root.append(pre);
      }
      continue;
    }
    if (code) {
      code.append(document.createTextNode(`${line}\n`));
      continue;
    }
    if (!line.trim()) { blocks.paragraph = null; blocks.list = null; continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const bullet = /^\s*(?:([-+*])|\d+[.)])\s+(.+)$/.exec(line);
    if (heading) {
      const [, level = "", content = ""] = heading;
      const element = document.createElement(`h${level.length}`);
      inline(element, content);
      root.append(element);
      blocks.paragraph = null;
      blocks.list = null;
    } else if (bullet) {
      const tag = bullet[1] ? "ul" : "ol";
      if (blocks.list?.tagName.toLowerCase() !== tag) {
        blocks.list = document.createElement(tag);
        root.append(blocks.list);
      }
      const li = document.createElement("li");
      inline(li, bullet[2] ?? "");
      blocks.list.append(li);
      blocks.paragraph = null;
    } else {
      blocks.list = null;
      const quote = /^>\s?(.*)$/.exec(line);
      const tag = quote ? "blockquote" : "p";
      if (blocks.paragraph?.tagName.toLowerCase() !== tag) {
        blocks.paragraph = document.createElement(tag);
        root.append(blocks.paragraph);
      } else blocks.paragraph.append(document.createElement("br"));
      inline(blocks.paragraph, quote ? quote[1] ?? "" : line);
    }
  }
  return root.innerHTML;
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
