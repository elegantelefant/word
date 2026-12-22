// ABOUTME: Safe Markdown-to-HTML serializer for Outlook replies with a strict 30,000-byte UTF-8 cap.
// ABOUTME: Builds only allowlisted DOM nodes (never assigns .innerHTML), escapes raw HTML, and blocks unsafe URLs/images.

export const MAX_REPLY_HTML_BYTES = 30_000;

export interface ReplyHtmlResult {
  html: string;
  byteLength: number;
  truncated: boolean;
}

const encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function isSafeReplyHref(rawHref: string): boolean {
  const href = rawHref.trim();
  if (!href || /[\u0000-\u001f\u007f]/.test(href)) return false;
  return /^(https?:\/\/|mailto:)/i.test(href);
}

function appendInline(parent: HTMLElement, text: string): void {
  const tokens = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|\*([^*\n]+)\*|_([^_\n]+)_|(!?)\[([^\]]+)\]\(([^\s)]+)\)/g;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    parent.append(document.createTextNode(text.slice(offset, match.index)));
    const [, code, bold, boldAlt, emphasis, emphasisAlt, image, label, href = ""] = match;
    if (label !== undefined) {
      if (!image && isSafeReplyHref(href)) {
        const link = document.createElement("a");
        link.setAttribute("href", href.trim());
        link.textContent = label;
        parent.append(link);
      } else {
        parent.append(document.createTextNode(label));
      }
    } else {
      const tag = code !== undefined ? "code" : bold !== undefined || boldAlt !== undefined ? "strong" : "em";
      const element = document.createElement(tag);
      element.textContent = code ?? bold ?? boldAlt ?? emphasis ?? emphasisAlt ?? "";
      parent.append(element);
    }
    offset = match.index + match[0].length;
  }
  parent.append(document.createTextNode(text.slice(offset)));
}

function buildReplyDom(markdown: string): HTMLDivElement {
  const root = document.createElement("div");
  const blocks: { paragraph: HTMLElement | null; list: HTMLElement | null } = { paragraph: null, list: null };
  let code: HTMLElement | null = null;
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      blocks.paragraph = null;
      blocks.list = null;
      if (code) {
        code = null;
      } else {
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
      appendInline(element, content);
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
      appendInline(li, bullet[2] ?? "");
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
      appendInline(blocks.paragraph, quote ? quote[1] ?? "" : line);
    }
  }
  return root;
}

/** Renders Markdown as safe HTML for Outlook compose insertion without a reply-form byte cap. */
export function markdownToSafeHtml(markdown: string): string {
  return buildReplyDom(markdown).innerHTML;
}

function truncateSingleBlock(text: string, maxBytes: number): string {
  const emptyP = "<p></p>";
  if (utf8ByteLength(emptyP) > maxBytes) return "";

  const codePoints = Array.from(text);
  const measure = (count: number): string => {
    const p = document.createElement("p");
    p.textContent = codePoints.slice(0, count).join("");
    const wrap = document.createElement("div");
    wrap.append(p);
    return wrap.innerHTML;
  };

  let low = 0;
  let high = codePoints.length;
  let best = emptyP;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = measure(mid);
    if (utf8ByteLength(candidate) <= maxBytes) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/** Renders Markdown as safe HTML guaranteed to be <= maxBytes UTF-8 bytes without malformed tags. */
export function renderReplyHtml(markdown: string, maxBytes = MAX_REPLY_HTML_BYTES): ReplyHtmlResult {
  const root = buildReplyDom(markdown);
  let html = root.innerHTML;
  let byteLength = utf8ByteLength(html);

  if (byteLength <= maxBytes) {
    return { html, byteLength, truncated: false };
  }

  while (root.childNodes.length > 1 && byteLength > maxBytes) {
    root.removeChild(root.lastChild!);
    html = root.innerHTML;
    byteLength = utf8ByteLength(html);
  }

  if (byteLength > maxBytes) {
    html = truncateSingleBlock(root.textContent ?? "", maxBytes);
    byteLength = utf8ByteLength(html);
  }

  return { html, byteLength, truncated: true };
}
