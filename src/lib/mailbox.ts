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
  insert: (text) =>
    call<void>((done) => item()!.body.setSelectedDataAsync(text, { coercionType: Office.CoercionType.Text }, done)),
};
