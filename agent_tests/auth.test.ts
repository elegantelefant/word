// ABOUTME: Tests for auth token persistence (save, load, clear) and the sign-in dialog URL.
// ABOUTME: Verifies in-memory S256 binding, the dialog origin check on every Office client, and no unbound popup.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { getSavedToken, saveToken, clearToken, openLoginDialog, tokenExpiresAt, setClickOnlySignIn, signInNeedsClick } from "@/api/auth";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
});

afterEach(() => {
  // Drop the own properties the Office stub set; History.prototype's methods show through again.
  Reflect.deleteProperty(history, "replaceState");
  Reflect.deleteProperty(history, "pushState");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("JWT expiry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
  });

  it("decodes exp from an unpadded base64url payload as epoch milliseconds", () => {
    const expiresAt = Date.now() + 3_600_000;
    const payload = btoa(JSON.stringify({ exp: expiresAt / 1000, note: ">>>???~~~".repeat(3) }))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(payload).toMatch(/[-_]/);
    expect(payload).not.toMatch(/=$/);

    expect(tokenExpiresAt(`header.${payload}.signature`)).toBe(expiresAt);
    vi.advanceTimersByTime(30_000);
    expect(tokenExpiresAt(`header.${payload}.signature`)).toBe(expiresAt);
  });

  it("preserves an already expired timestamp, including zero", () => {
    const payload = btoa(JSON.stringify({ exp: 0 }));
    expect(tokenExpiresAt(`header.${payload}.signature`)).toBe(0);
  });

  it.each(["", "opaque-token", "header.%.signature", "header.bm90LWpzb24.signature"])(
    "returns null for an unreadable token %s", (token) => {
      expect(tokenExpiresAt(token)).toBeNull();
    },
  );

  it.each([{}, { exp: "1793797200" }, { exp: null }, { exp: true }, { exp: 1e308 }, null])(
    "returns null when the payload has no finite numeric expiry: %j", (payload) => {
      expect(tokenExpiresAt(`header.${btoa(JSON.stringify(payload))}.signature`)).toBeNull();
    },
  );
});

describe("auth token persistence", () => {
  it("returns null when no token saved", () => {
    expect(getSavedToken()).toBeNull();
  });

  it("saves and retrieves token in sessionStorage without writing to localStorage", () => {
    saveToken("jwt-test-123");
    expect(getSavedToken()).toBe("jwt-test-123");
    expect(sessionStorage.getItem("elefant_token")).toBe("jwt-test-123");
    expect(localStorage.getItem("elefant_token")).toBeNull();
  });

  it("scrubs legacy elefant_token from localStorage on load, save, and clear", () => {
    localStorage.setItem("elefant_token", "legacy-disk-token");
    expect(getSavedToken()).toBeNull();
    expect(localStorage.getItem("elefant_token")).toBeNull();

    localStorage.setItem("elefant_token", "legacy-disk-token");
    saveToken("session-token");
    expect(localStorage.getItem("elefant_token")).toBeNull();
    expect(sessionStorage.getItem("elefant_token")).toBe("session-token");

    localStorage.setItem("elefant_token", "legacy-disk-token");
    clearToken();
    expect(localStorage.getItem("elefant_token")).toBeNull();
    expect(sessionStorage.getItem("elefant_token")).toBeNull();
  });

  it("clears saved token", () => {
    saveToken("jwt-test-123");
    clearToken();
    expect(getSavedToken()).toBeNull();
  });

  it("overwrites existing token", () => {
    saveToken("old-token");
    saveToken("new-token");
    expect(getSavedToken()).toBe("new-token");
  });
});

type DialogHandler = (arg: { message?: string; origin?: string }) => void;

function stubOfficeDialog(onOpen: (url: string) => void = () => {}, dialogOrigin = true) {
  const handlers: Record<string, DialogHandler> & { open?: boolean } = {};
  // office.js nulls these in every Office host except Outlook Android.
  Object.assign(history, { replaceState: null, pushState: null });
  vi.stubGlobal("Word", {});
  vi.stubGlobal("Office", {
    context: {
      requirements: {
        isSetSupported: (name: string, version: string) => dialogOrigin && name === "DialogOrigin" && version === "1.1",
      },
      ui: {
        displayDialogAsync: (url: string, _options: unknown, done: (result: unknown) => void) => {
          onOpen(url);
          handlers.open = true;
          done({
            status: "succeeded",
            value: {
              addEventHandler: (type: string, handler: DialogHandler) => {
                handlers[type] = handler;
              },
              close: () => {
                handlers.open = false;
              },
            },
          });
        },
      },
    },
  });
  return handlers;
}

describe("sign-in dialog", () => {
  let fetchExchange: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    fetchExchange = vi.fn().mockResolvedValue(new Response(JSON.stringify({ token: "jwt-1" })));
    vi.stubGlobal("fetch", fetchExchange);
  });

  async function startDialog(dialogOrigin = true) {
    let opened = "";
    const handlers = stubOfficeDialog((url) => { opened = url; }, dialogOrigin);
    const login = openLoginDialog();
    // Attach a rejection handler before delivering a failing dialog response.
    void login.catch(() => {});
    await vi.waitFor(() => expect(handlers.open).toBe(true));
    return { handlers, login, url: new URL(opened) };
  }

  function send(handlers: ReturnType<typeof stubOfficeDialog>, data: unknown, origin = window.location.origin) {
    handlers.DialogMessageReceived({ origin, message: JSON.stringify(data) });
  }

  it("binds the dialog code to an in-memory S256 verifier and saves only the exchanged token", async () => {
    const localWrite = vi.spyOn(Storage.prototype, "setItem");
    const { handlers, login, url } = await startDialog();
    expect(url.origin).toBe(window.location.origin);
    expect(url.pathname).toBe("/sign-in.html");
    const challenge = url.searchParams.get("challenge");
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([...url.searchParams.keys()]).toEqual(["challenge"]);
    expect(localWrite).not.toHaveBeenCalled();
    expect(fetchExchange).not.toHaveBeenCalled();

    send(handlers, { code: "one-use-code" });
    await expect(login).resolves.toBe("jwt-1");
    expect(fetchExchange).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetchExchange.mock.calls[0];
    expect(endpoint).toBe("https://elefant.legal/api/integrations/word/exchange");
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({ "Content-Type": "application/json" });
    const { verifier, ...rest } = JSON.parse(options.body);
    expect(rest).toEqual({ code: "one-use-code" });
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
    expect(url.href).not.toContain(verifier);
    expect(localWrite.mock.calls).toEqual([["elefant_token", "jwt-1"]]);
    expect(sessionStorage.getItem("elefant_token")).toBe("jwt-1");
    expect(localStorage.getItem("elefant_token")).toBeNull();
    expect(getSavedToken()).toBe("jwt-1");
    expect(handlers.open).toBe(false);
  });

  it("generates a fresh verifier for each dialog", async () => {
    const first = await startDialog();
    send(first.handlers, { code: "first-code" });
    await first.login;
    fetchExchange.mockResolvedValueOnce(new Response(JSON.stringify({ token: "jwt-2" })));
    const second = await startDialog();
    send(second.handlers, { code: "second-code" });
    await second.login;
    expect(second.url.searchParams.get("challenge")).not.toBe(first.url.searchParams.get("challenge"));
    expect(JSON.parse(fetchExchange.mock.calls[1][1].body).verifier)
      .not.toBe(JSON.parse(fetchExchange.mock.calls[0][1].body).verifier);
  });

  it.each([
    ["https://evil.example", true],
    ["https://elefant.legal", true],
    [undefined, true],
    ["https://evil.example", false],
    ["https://elefant.legal", false],
  ] as const)(
    "rejects a code from an origin other than the pane's: %s (DialogOrigin 1.1 supported: %s)", async (origin, dialogOrigin) => {
      const { handlers, login } = await startDialog(dialogOrigin);
      handlers.DialogMessageReceived({ origin, message: JSON.stringify({ code: "stolen" }) });
      await expect(login).rejects.toThrow("Dialog message from an unexpected origin");
      expect(handlers.open).toBe(false);
      expect(fetchExchange).not.toHaveBeenCalled();
      expect(getSavedToken()).toBeNull();
    },
  );

  it("redeems a code without an origin on a client that lacks DialogOrigin 1.1", async () => {
    const { handlers, login } = await startDialog(false);
    handlers.DialogMessageReceived({ message: JSON.stringify({ code: "older-client-code" }) });
    await expect(login).resolves.toBe("jwt-1");
    expect(JSON.parse(fetchExchange.mock.calls[0][1].body).code).toBe("older-client-code");
  });

  it("fails at once without Office's dialog API and never opens a browser popup", async () => {
    const popup = vi.spyOn(window, "open");
    await expect(openLoginDialog()).rejects.toThrow("Failed to open login dialog");
    expect(popup).not.toHaveBeenCalled();
    expect(fetchExchange).not.toHaveBeenCalled();
  });

  it("closes the dialog and reports a callback error", async () => {
    const { handlers, login } = await startDialog();
    send(handlers, { error: "token_unavailable" });
    await expect(login).rejects.toThrow("token_unavailable");
    expect(handlers.open).toBe(false);
    expect(fetchExchange).not.toHaveBeenCalled();
  });

  it.each([{}, { token: "unbound-token" }, { code: 1 }, { code: "" }])(
    "rejects a response without a code: %j", async (data) => {
      const { handlers, login } = await startDialog();
      send(handlers, data);
      await expect(login).rejects.toThrow("No code in dialog response");
      expect(fetchExchange).not.toHaveBeenCalled();
      expect(getSavedToken()).toBeNull();
    },
  );

  it("closes the dialog when its message is not JSON", async () => {
    const { handlers, login } = await startDialog();
    handlers.DialogMessageReceived({ origin: window.location.origin, message: "not json" });
    await expect(login).rejects.toThrow("Invalid dialog response");
    expect(handlers.open).toBe(false);
  });

  it.each(["http", "network", "missing token", "invalid token", "invalid json"])(
    "does not save a token when exchange fails: %s", async (failure) => {
      saveToken("previous-token");
      if (failure === "network") fetchExchange.mockRejectedValueOnce(new Error("offline"));
      else fetchExchange.mockResolvedValueOnce(failure === "http"
        ? new Response(JSON.stringify({ token: "untrusted" }), { status: 401 })
        : failure === "invalid json" ? new Response("not json")
        : new Response(JSON.stringify(failure === "missing token" ? {} : { token: 123 })));
      const { handlers, login } = await startDialog();
      send(handlers, { code: "bad-code" });
      await expect(login).rejects.toThrow();
      expect(handlers.open).toBe(false);
      expect(getSavedToken()).toBe("previous-token");
    },
  );

  it("redeems only the first dialog message even if closing fires an event", async () => {
    const { handlers, login } = await startDialog();
    send(handlers, { code: "one-use-code" });
    handlers.DialogEventReceived({});
    send(handlers, { code: "one-use-code" });
    await expect(login).resolves.toBe("jwt-1");
    expect(fetchExchange).toHaveBeenCalledTimes(1);
  });

  it("rejects a dialog closed before receiving a code and ignores later messages", async () => {
    const { handlers, login } = await startDialog();
    handlers.DialogEventReceived({});
    await expect(login).rejects.toThrow("Login dialog was closed");
    send(handlers, { code: "late-code" });
    expect(fetchExchange).not.toHaveBeenCalled();
  });

  it("opens the bound Office dialog inside Outlook, where there is no Word API", async () => {
    let opened = "";
    const handlers = stubOfficeDialog((url) => { opened = url; });
    vi.stubGlobal("Word", undefined);
    (Office.context as unknown as { mailbox: unknown }).mailbox = { item: {} };
    const login = openLoginDialog();
    await vi.waitFor(() => expect(handlers.open).toBe(true));
    send(handlers, { code: "mail-code" });
    await expect(login).resolves.toBe("jwt-1");
    expect(new URL(opened).searchParams.get("challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("forwards the challenge and pane origin from the start page to Elefant", () => {
    const replace = vi.fn();
    const challenge = "a".repeat(43);
    runInNewContext(readFileSync("public/sign-in.js", "utf8"), {
      location: { origin: "https://addin.elefant.legal", search: `?challenge=${challenge}`, replace },
      URLSearchParams,
    });
    const target = new URL(replace.mock.calls[0][0]);
    expect(`${target.origin}${target.pathname}`).toBe("https://elefant.legal/integrations/word/callback");
    expect(target.searchParams.get("parent")).toBe("https://addin.elefant.legal");
    expect(target.searchParams.get("challenge")).toBe(challenge);
  });
});

describe("click-only sign-in (Teams)", () => {
  afterEach(() => setClickOnlySignIn(null));

  it("signs in through the registered click-only sign-in and keeps its token", async () => {
    setClickOnlySignIn(async () => "teams.jwt.token");

    await expect(openLoginDialog()).resolves.toBe("teams.jwt.token");
    expect(getSavedToken()).toBe("teams.jwt.token");
  });

  it("reports that sign-in needs a click only once a host registers one", () => {
    expect(signInNeedsClick()).toBe(false);
    setClickOnlySignIn(async () => "teams.jwt.token");
    expect(signInNeedsClick()).toBe(true);
  });
});

describe("reauth prompt", () => {
  it("keeps failed sign-in retryable and prevents duplicate clicks while pending", async () => {
    const { showReauthPrompt } = await import("@/api/auth");
    let reject!: (error: Error) => void;
    const signIn = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    const remove = showReauthPrompt(signIn, false);
    try {
      const button = document.querySelector<HTMLButtonElement>('button')!;
      expect(document.querySelector('[role="status"]')).toHaveTextContent("Your Elefant session is ending. Sign in again to keep using your account.");
      button.click();
      button.click();
      expect(signIn).toHaveBeenCalledTimes(1);
      expect(button).toBeDisabled();
      reject(new Error("Popup blocked"));
      await vi.waitFor(() => expect(button).toBeEnabled());
      expect(document.querySelector('[role="status"]')).toHaveTextContent("Sign-in didn't finish. Click Sign in again to try again.");
      expect(button).toHaveTextContent("Sign in again");
    } finally {
      remove();
    }
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it("flips the primary Sign in again button in dark mode and lets users dismiss the banner", async () => {
    const { showReauthPrompt } = await import("@/api/auth");
    const onDismiss = vi.fn();
    const remove = showReauthPrompt(vi.fn(), true, onDismiss);
    try {
      const status = document.querySelector('[role="status"]')!;
      expect(status).toHaveTextContent("Your Elefant session has expired. Sign in again to continue.");
      const buttons = Array.from(status.querySelectorAll<HTMLButtonElement>("button"));
      expect(buttons.map((b) => b.textContent)).toEqual(["Sign in again", "Dismiss"]);
      expect(buttons[0]!.className).toMatch(/\bdark:bg-primary-foreground\b/);
      expect(buttons[0]!.className).toMatch(/\bdark:text-primary\b/);

      buttons[1]!.click();
      expect(document.querySelector('[role="status"]')).toBeNull();
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      remove();
    }
  });
});
