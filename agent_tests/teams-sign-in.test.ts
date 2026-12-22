// ABOUTME: Tests for parsing the Teams sign-in popup result (PKCE code or legacy token) and start-page redirect.
// ABOUTME: The popup's last page reports {"code"} (or legacy {"token"} while monorepo#16717 rolls out) or {"error"}.

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, it, expect, vi } from "vitest";
import { parseSignInResult } from "@/lib/teams";

// teams-js asks a CDN for its host-origin list on import; keep the test offline.
vi.hoisted(() => {
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
});

describe("parseSignInResult", () => {
  it("returns the PKCE code the popup reported", () => {
    expect(parseSignInResult('{"code":"one-use-pkce-code"}')).toEqual({ code: "one-use-pkce-code" });
  });

  it("supports legacy token results while monorepo#16717 rolls out", () => {
    expect(parseSignInResult('{"token":"jwt.payload.sig"}')).toEqual({ token: "jwt.payload.sig" });
  });

  it("raises the popup's own error when neither code nor token was returned", () => {
    expect(() => parseSignInResult('{"error":"token_unavailable"}')).toThrow("Sign-in failed: token_unavailable");
  });

  it("rejects a result that is not the popup's JSON", () => {
    expect(() => parseSignInResult("not json")).toThrow("Sign-in returned an unreadable result");
  });
});

describe("public/teams-sign-in.js", () => {
  it("forwards the S256 PKCE challenge to the Elefant Teams callback page", () => {
    const replace = vi.fn();
    const challenge = "a".repeat(43);
    runInNewContext(readFileSync("public/teams-sign-in.js", "utf8"), {
      location: { search: `?challenge=${challenge}`, replace },
      URLSearchParams,
    });
    const target = new URL(replace.mock.calls[0]![0]);
    expect(`${target.origin}${target.pathname}`).toBe("https://elefant.legal/integrations/teams/callback");
    expect(target.searchParams.get("challenge")).toBe(challenge);
  });

  it("redirects cleanly to the Teams callback page even without a challenge parameter", () => {
    const replace = vi.fn();
    runInNewContext(readFileSync("public/teams-sign-in.js", "utf8"), {
      location: { search: "", replace },
      URLSearchParams,
    });
    expect(replace).toHaveBeenCalledWith("https://elefant.legal/integrations/teams/callback");
  });
});
