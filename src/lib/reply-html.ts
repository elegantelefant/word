// ABOUTME: Safe Markdown-to-HTML serializer for Outlook replies (compose insertion & read-mode displayReplyForm).
// ABOUTME: Builds only safe DOM nodes (no raw HTML, no images, web/mail links only) and enforces Outlook's 30 KB UTF-8 cap.

/** Stay safely beneath Outlook's 32 KB displayReplyForm HTML body ceiling. */
export const MAX_REPLY_HTML_BYTES = 30_000;

export interface ReplyHtmlResult {
  html: string;
  bytes: number;
  exceedsLimit: boolean;
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

/**
 * Render the Markdown used in replies, building only safe elements and text nodes.
 * Raw HTML stays literal; images never load and links allow only web/mail addresses.
 */
export function replyHtml(markdown: string): string {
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
        } else {
          parent.append(document.createTextNode(label));
        }
      } else {
        const element = document.createElement(
          code !== undefined ? "code" : bold !== undefined || boldAlt !== undefined ? "strong" : "em",
        );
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
    if (!line.trim()) {
      blocks.paragraph = null;
      blocks.list = null;
      continue;
    }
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
      } else {
        blocks.paragraph.append(document.createElement("br"));
      }
      inline(blocks.paragraph, quote ? quote[1] ?? "" : line);
    }
  }
  return root.innerHTML;
}

/** Render safe reply HTML and measure its UTF-8 byte length against Outlook's reply-form cap. */
export function renderReplyHtml(markdown: string, maxBytes = MAX_REPLY_HTML_BYTES): ReplyHtmlResult {
  const html = replyHtml(markdown);
  const bytes = utf8ByteLength(html);
  return {
    html,
    bytes,
    exceedsLimit: bytes > maxBytes,
  };
}
