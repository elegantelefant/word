// ABOUTME: Runs the Office dialog completion script in jsdom on the pane's own origin.
// ABOUTME: Pins fragment clearing under office.js's nulled history, code/error delivery, and the stuck-page notice.

import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const pages: JSDOM[] = [];

afterEach(() => {
  pages.splice(0).forEach((page) => page.window.close());
});

// The approved sign-in failure string, as the pane shows it in SettingsPanel.tsx.
const STUCK = "Sign-in didn't finish. Try again.";

function load(fragment: string, context: "dialog" | "pane" | "browser" | "no ui" = "dialog") {
  const page = new JSDOM(readFileSync("public/sign-in-done.html", "utf8").replace(/<script[^>]*><\/script>/g, ""), {
    url: `https://addin.elefant.legal/sign-in-done.html${fragment}`,
    runScripts: "outside-only",
  });
  pages.push(page);
  const messageParent = vi.fn<(message: string) => void>(() => {
    expect(page.window.location.hash).toBe("");
  });
  let ready = () => {};
  if (context !== "browser") {
    // office.js nulls these in every Office host except Outlook Android.
    Object.assign(page.window.history, { replaceState: null, pushState: null });
    // Faithful to office.js: Office.context.isDialog is not public API, so the stub omits it;
    // initWebDialog gives a dialog a ChildUI with messageParent and a pane a ParentUI without one.
    const ui = context === "dialog" ? { messageParent } : context === "pane" ? { displayDialogAsync: vi.fn() } : undefined;
    Object.assign(page.window, { Office: {
      onReady: (callback: () => void) => { ready = callback; },
      context: { ui },
    } });
  }
  page.window.eval(readFileSync("public/sign-in-done.js", "utf8"));
  return { page, messageParent, ready: () => ready(), text: () => page.window.document.body.textContent?.trim() };
}

describe("Office sign-in completion page", () => {
  it("clears the fragment and posts only the code after Office is ready", () => {
    const { page, messageParent, ready } = load("#code=one%2Buse%2Fcode&token=must-not-leak");
    expect(messageParent).not.toHaveBeenCalled();
    ready();
    expect(page.window.location.href).toBe("https://addin.elefant.legal/sign-in-done.html");
    expect(messageParent).toHaveBeenCalledTimes(1);
    expect(JSON.parse(messageParent.mock.calls[0][0])).toEqual({ code: "one+use/code" });
  });

  it("clears the fragment at once, before Office is ready", () => {
    const { page } = load("#code=one-use-code");
    expect(page.window.location.href).toBe("https://addin.elefant.legal/sign-in-done.html");
  });

  it("clears the fragment and posts nothing when office.js never loads", () => {
    const { page } = load("#code=one-use-code", "browser");
    expect("Office" in page.window).toBe(false);
    expect(page.window.location.hash).toBe("");
  });

  it("posts the callback error after clearing the fragment", () => {
    const { messageParent, ready } = load("#error=access_denied");
    ready();
    expect(JSON.parse(messageParent.mock.calls[0][0])).toEqual({ error: "access_denied" });
  });

  it.each(["", "#code=", "#token=unbound"])("reports a missing code for fragment %s", (fragment) => {
    const { messageParent, ready } = load(fragment);
    ready();
    expect(JSON.parse(messageParent.mock.calls[0][0])).toEqual({ error: "code_unavailable" });
  });

  it.each(["pane", "browser", "no ui"] as const)("clears the fragment and posts nothing outside a dialog: %s", (context) => {
    const { page, messageParent, ready } = load("#code=not-for-a-dialog", context);
    ready();
    expect(messageParent).not.toHaveBeenCalled();
    expect(page.window.location.hash).toBe("");
  });

  it("posts from a dialog whose Office.context has no isDialog property", () => {
    const { messageParent, ready } = load("#code=one-use-code");
    ready();
    expect(messageParent).toHaveBeenCalledTimes(1);
  });

  it("keeps the completing text once the message is posted", () => {
    vi.useFakeTimers();
    const { ready, text } = load("#code=one-use-code");
    ready();
    vi.runAllTimers();
    vi.useRealTimers();
    expect(text()).toBe("Completing Elefant sign-in…");
  });

  it.each(["dialog", "pane", "browser", "no ui"] as const)("tells the user to retry when nothing is posted within five seconds: %s", (context) => {
    vi.useFakeTimers();
    const { text } = load("#code=one-use-code", context);
    vi.advanceTimersByTime(5000);
    vi.useRealTimers();
    expect(text()).toBe(STUCK);
  });

  it("loads office.js in the head before the external completion script, without inline scripts", () => {
    const page = new JSDOM(readFileSync("public/sign-in-done.html", "utf8"));
    pages.push(page);
    const scripts = [...page.window.document.querySelectorAll("script")];
    expect(scripts.map((script) => script.getAttribute("src"))).toEqual([
      "https://appsforoffice.microsoft.com/lib/1/hosted/office.js",
      "sign-in-done.js",
    ]);
    expect(scripts[0].parentElement?.tagName).toBe("HEAD");
    expect(scripts.every((script) => script.textContent?.trim() === "")).toBe(true);
  });

  it("shows the pane's approved sign-in failure string, word for word", () => {
    expect(readFileSync("src/components/SettingsPanel.tsx", "utf8")).toContain(`>${STUCK}<`);
  });
});
