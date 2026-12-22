// ABOUTME: Runs the tab's Pro sign-in through the real @microsoft/teams-js against a stand-in Teams host window.
// ABOUTME: The host answers the way Teams does after the Elefant callback page calls notifySuccess / notifyFailure.
// @vitest-environment-options {"url": "https://addin.elefant.legal/teams.html"}

import { createHash, webcrypto } from "node:crypto";
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { clearToken, getSavedToken, openLoginDialog, setClickOnlySignIn } from "@/api/auth";

const TEAMS_ORIGIN = "https://teams.microsoft.com";
// What a Teams web host answers to initialize: frame context, client type, runtime config, SDK version.
const TEAMS_RUNTIME = JSON.stringify({ apiVersion: 4, supports: { pages: { tabs: {} }, teamsCore: {} } });

interface HostMessage {
  id: number;
  uuidAsString?: string;
  func: string;
  args: unknown[];
}

// What the host hands back when the popup's last page reports: [succeeded, result string].
// null: the popup is still open (the user has not clicked Continue on the callback page yet).
let popupOutcome: [boolean, string] | null = [true, ""];
let finishPopup: (outcome: [boolean, string]) => void = () => {};
let onPopupOpened: (() => void) | null = null;
const authenticateCalls: unknown[][] = [];

function answer(host: Window, request: HostMessage, args: unknown[]) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { id: request.id, uuidAsString: request.uuidAsString, args },
      origin: TEAMS_ORIGIN,
      source: host,
    }),
  );
}

let exchangeHandler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> =
  () => Promise.reject(new Error("offline"));

beforeAll(async () => {
  vi.stubGlobal("crypto", webcrypto);
  // teams-js asks a CDN for its host-origin list on import; offline it uses its built-in list.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => exchangeHandler(input, init));

  const frame = document.createElement("iframe");
  document.body.append(frame);
  const host = frame.contentWindow!;
  host.postMessage = ((request: HostMessage) => {
    if (request.func === "initialize") {
      setTimeout(() => answer(host, request, ["content", "web", TEAMS_RUNTIME, "2.58.0"]));
    } else if (request.func === "authentication.authenticate") {
      authenticateCalls.push(request.args);
      finishPopup = (outcome) => answer(host, request, outcome);
      onPopupOpened?.();
      onPopupOpened = null;
      if (popupOutcome) {
        const outcome = popupOutcome;
        setTimeout(() => finishPopup(outcome));
      }
    }
  }) as Window["postMessage"];
  // The tab runs framed inside Teams: teams-js talks to window.parent.
  Object.defineProperty(window, "parent", { value: host, configurable: true });

  const { startTeams, signInWithTeams } = await import("@/lib/teams");
  expect(await startTeams()).toBe(true);
  setClickOnlySignIn(signInWithTeams);
});

beforeEach(() => {
  exchangeHandler = () => Promise.reject(new Error("offline"));
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Pro sign-in inside Teams (real teams-js, stand-in host)", () => {
  it("waits as long as the user takes to click Continue on the Elefant callback page", async () => {
    const USER_PAUSE_MS = 10 * 60_000;
    vi.useFakeTimers();
    popupOutcome = null;
    const opened = new Promise<void>((resolve) => { onPopupOpened = resolve; });
    let settled = false;
    const signIn = openLoginDialog().finally(() => { settled = true; });
    await opened;

    await vi.advanceTimersByTimeAsync(USER_PAUSE_MS);
    expect(settled).toBe(false);

    finishPopup([true, JSON.stringify({ token: "pro.jwt.after.continue" })]);
    await expect(signIn).resolves.toBe("pro.jwt.after.continue");
  });

  it("opens a 600 x 535 popup on the tab's own sign-in start page with an S256 PKCE challenge", async () => {
    popupOutcome = [true, JSON.stringify({ token: "pro.jwt.one" })];
    await openLoginDialog();
    const [url, width, height] = authenticateCalls.at(-1)!.slice(0, 3) as [string, number, number];
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(`${window.location.origin}/teams-sign-in.html`);
    expect(parsed.searchParams.get("challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([width, height]).toEqual([600, 535]);
  });

  it("exchanges a PKCE code with the in-memory S256 verifier via /api/integrations/word/exchange (#195)", async () => {
    const exchangeCalls: Array<{ url: string; init?: RequestInit }> = [];
    exchangeHandler = async (input, init) => {
      exchangeCalls.push({ url: String(input), init });
      return new Response(JSON.stringify({ token: "pro.jwt.pkce" }), { status: 200 });
    };
    popupOutcome = [true, JSON.stringify({ code: "teams-pkce-code" })];

    await expect(openLoginDialog()).resolves.toBe("pro.jwt.pkce");

    const [popupUrl] = authenticateCalls.at(-1)! as [string];
    const challenge = new URL(popupUrl).searchParams.get("challenge")!;
    expect(exchangeCalls).toHaveLength(1);
    expect(exchangeCalls[0]!.url).toBe("https://elefant.legal/api/integrations/word/exchange");
    expect(exchangeCalls[0]!.init?.method).toBe("POST");
    const body = JSON.parse(String(exchangeCalls[0]!.init?.body)) as { code: string; verifier: string };
    expect(body.code).toBe("teams-pkce-code");
    expect(body.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createHash("sha256").update(body.verifier).digest("base64url")).toBe(challenge);
    expect(popupUrl).not.toContain(body.verifier);
    expect(getSavedToken()).toBe("pro.jwt.pkce");
    expect(sessionStorage.getItem("elefant_token")).toBe("pro.jwt.pkce");
    expect(localStorage.getItem("elefant_token")).toBeNull();
  });

  it("rejects when PKCE code exchange fails and keeps any previous session", async () => {
    popupOutcome = [true, JSON.stringify({ token: "pro.jwt.kept" })];
    await openLoginDialog();

    exchangeHandler = async () => new Response(JSON.stringify({ error: "invalid_code" }), { status: 401 });
    popupOutcome = [true, JSON.stringify({ code: "bad-code" })];
    await expect(openLoginDialog()).rejects.toThrow("Could not exchange sign-in code");
    expect(getSavedToken()).toBe("pro.jwt.kept");
  });

  it("keeps the legacy token the callback page passed to notifySuccess while monorepo#16717 rolls out", async () => {
    popupOutcome = [true, JSON.stringify({ token: "pro.jwt.two" })];
    await expect(openLoginDialog()).resolves.toBe("pro.jwt.two");
    expect(getSavedToken()).toBe("pro.jwt.two");
  });

  it("reports the callback page's notifyFailure reason", async () => {
    popupOutcome = [false, JSON.stringify({ error: "token_unavailable" })];
    await expect(openLoginDialog()).rejects.toThrow("Sign-in failed: token_unavailable");
  });

  it("reports a popup the user closed", async () => {
    popupOutcome = [false, "CancelledByUser"];
    await expect(openLoginDialog()).rejects.toThrow("Sign-in failed: CancelledByUser");
  });

  it("rejects a notifySuccess result without a token and keeps the previous session", async () => {
    popupOutcome = [true, JSON.stringify({ token: "pro.jwt.kept" })];
    await openLoginDialog();
    popupOutcome = [true, JSON.stringify({ error: "token_unavailable" })];
    await expect(openLoginDialog()).rejects.toThrow("Sign-in failed: token_unavailable");
    expect(getSavedToken()).toBe("pro.jwt.kept");
  });
});
