// ABOUTME: Unit tests for src/lib/reply-html.ts (safe Markdown -> HTML serialization and 30 KB UTF-8 cap).
// ABOUTME: Verifies XSS neutralization, link protocol filtering, image suppression, CRLF handling, and UTF-8 byte counting.

import { describe, it, expect } from "vitest";
import { MAX_REPLY_HTML_BYTES, renderReplyHtml, replyHtml, utf8ByteLength } from "@/lib/reply-html";

describe("replyHtml", () => {
  it("renders standard Markdown structures safely", () => {
    const md = [
      "## Summary",
      "",
      "Please review **clause 4** and *schedule 1* (`v2`).",
      "Next line in same paragraph.",
      "",
      "- Item one",
      "- Item two",
      "",
      "1. First",
      "2. Second",
      "",
      "> Quoted language",
      "",
      "```",
      "a < b && c > d",
      "```",
      "",
      "See [Elefant](https://elefant.legal/docs) or [counsel](mailto:counsel@example.com).",
    ].join("\r\n");

    const html = replyHtml(md);
    const root = document.createElement("div");
    root.innerHTML = html;

    expect(root.querySelector("h2")).toHaveTextContent("Summary");
    expect(root.querySelector("strong")).toHaveTextContent("clause 4");
    expect(root.querySelector("em")).toHaveTextContent("schedule 1");
    expect(root.querySelector("p code")).toHaveTextContent("v2");
    expect(root.querySelector("p br")).not.toBeNull();
    expect([...root.querySelectorAll("ul li")].map((n) => n.textContent)).toEqual(["Item one", "Item two"]);
    expect([...root.querySelectorAll("ol li")].map((n) => n.textContent)).toEqual(["First", "Second"]);
    expect(root.querySelector("blockquote")).toHaveTextContent("Quoted language");
    expect(root.querySelector("pre code")).toHaveTextContent("a < b && c > d");
    expect([...root.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://elefant.legal/docs",
      "mailto:counsel@example.com",
    ]);
  });

  it("neutralizes raw HTML, dangerous link protocols, and remote images", () => {
    const hostile = [
      '<script>alert("xss")</script>',
      '<img src="x" onerror="alert(1)">',
      '<svg onload="alert(1)"></svg>',
      "[js](javascript:alert)",
      "[JS](JAVASCRIPT:alert)",
      "[data](data:text/html,boom)",
      "[vb](vbscript:msgbox)",
      "[file](file:///etc/passwd)",
      "![tracker](https://evil.example/pixel.gif)",
    ].join(" ");

    const html = replyHtml(hostile);
    const root = document.createElement("div");
    root.innerHTML = html;

    expect(root.querySelector("script, img, svg, iframe, a, [onerror], [onload]")).toBeNull();
    expect(root.textContent).toContain('<script>alert("xss")</script>');
    expect(root.textContent).toContain("js JS data vb file tracker");
  });
});

describe("renderReplyHtml UTF-8 byte cap", () => {
  it("reports under-limit replies as safe", () => {
    const result = renderReplyHtml("Agreed, we will execute by Friday.");
    expect(result.exceedsLimit).toBe(false);
    expect(result.bytes).toBe(utf8ByteLength(result.html));
    expect(result.bytes).toBeLessThan(MAX_REPLY_HTML_BYTES);
  });

  it("counts UTF-8 bytes (not UTF-16 code units) and flags replies over 30,000 UTF-8 bytes", () => {
    // Each CJK character is 1 UTF-16 code unit but 3 UTF-8 bytes: 10,500 chars => ~31,507 UTF-8 bytes > 30,000.
    const multibyte = "法".repeat(10_500);
    expect(multibyte.length).toBeLessThan(MAX_REPLY_HTML_BYTES);

    const result = renderReplyHtml(multibyte);
    expect(result.bytes).toBeGreaterThan(MAX_REPLY_HTML_BYTES);
    expect(result.exceedsLimit).toBe(true);
  });

  it("allows replies right at the 30,000-byte boundary", () => {
    // <p>...</p> adds 7 bytes
    const exact = "a".repeat(MAX_REPLY_HTML_BYTES - 7);
    const atLimit = renderReplyHtml(exact);
    expect(atLimit.bytes).toBe(MAX_REPLY_HTML_BYTES);
    expect(atLimit.exceedsLimit).toBe(false);

    const overByOne = renderReplyHtml(`${exact}b`);
    expect(overByOne.bytes).toBe(MAX_REPLY_HTML_BYTES + 1);
    expect(overByOne.exceedsLimit).toBe(true);
  });
});
