// ABOUTME: Runs the Office sign-in dialog's first page script against an office.js-shaped stub.
// ABOUTME: Pins that the redirect waits for Office to save the dialog host info, with a short fallback.

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const HOST_INFO = "Word$Web$16.01$en-US$$isDialog$$0";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function start(office: "ready later" | "never ready" | "absent") {
  const replace = vi.fn();
  const sessionStorage = new Map<string, string>();
  let ready = () => {};
  const context: Record<string, unknown> = {
    location: { origin: "https://addin.elefant.legal", search: "?challenge=c", replace },
    URLSearchParams,
    setTimeout,
    clearTimeout,
  };
  if (office !== "absent") {
    // office.js keeps the dialog host info from _host_Info in sessionStorage "hostInfoValue".
    context.Office = {
      onReady: (callback: () => void) => {
        ready = () => {
          sessionStorage.set("hostInfoValue", HOST_INFO);
          callback();
        };
      },
    };
  }
  runInNewContext(readFileSync("public/sign-in.js", "utf8"), context);
  return { replace, sessionStorage, ready: () => office === "ready later" && ready() };
}

describe("Office sign-in start page", () => {
  it("waits for Office to save the dialog host info before redirecting", () => {
    const { replace, sessionStorage, ready } = start("ready later");
    expect(replace).not.toHaveBeenCalled();
    ready();
    expect(sessionStorage.get("hostInfoValue")).toBe(HOST_INFO);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("redirects once only when Office becomes ready after the fallback", () => {
    const { replace, ready } = start("ready later");
    vi.advanceTimersByTime(3000);
    ready();
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("redirects after three seconds when Office never becomes ready", () => {
    const { replace } = start("never ready");
    vi.advanceTimersByTime(2999);
    expect(replace).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("redirects at once when office.js did not load", () => {
    const { replace } = start("absent");
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("loads office.js in the head before the external start script, without inline scripts", () => {
    const page = new JSDOM(readFileSync("public/sign-in.html", "utf8"));
    const scripts = [...page.window.document.querySelectorAll("script")];
    expect(scripts.map((script) => script.getAttribute("src"))).toEqual([
      "https://appsforoffice.microsoft.com/lib/1/hosted/office.js",
      "sign-in.js",
    ]);
    expect(scripts[0].parentElement?.tagName).toBe("HEAD");
    expect(scripts.every((script) => script.textContent?.trim() === "")).toBe(true);
    page.window.close();
  });
});
