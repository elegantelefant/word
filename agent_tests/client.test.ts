// ABOUTME: Tests for the base API fetch client.
// ABOUTME: Verifies auth headers, error handling, network errors, and token expiry.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { apiFetch, ApiError, NetworkError, contractFetch } from "@/api/client";
import { saveToken, getSavedToken, clearToken } from "@/api/auth";

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
});

describe("apiFetch", () => {
  it("sends GET request with auth header", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "123" }), { status: 200 }),
    );

    const result = await apiFetch<{ id: string }>("/me", "test-token");

    expect(result.id).toBe("123");
    const call = vi.mocked(fetch).mock.calls[0]!;
    expect(call[0]).toBe("https://elefant.legal/api/v4/api/v1/me");
    expect(call[1]!.method).toBe("GET");
    expect((call[1]!.headers as Record<string, string>)["Authorization"]).toBe("Bearer test-token");
  });

  it("sends POST with JSON body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ jobId: "abc" }), { status: 200 }),
    );

    await apiFetch("/review", "token", {
      method: "POST",
      body: { text: "hello" },
    });

    const call = vi.mocked(fetch).mock.calls[0]!;
    expect(call[1]!.method).toBe("POST");
    expect(JSON.parse(call[1]!.body as string)).toEqual({ text: "hello" });
  });

  it("throws ApiError on non-OK response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Not found", { status: 404 }),
    );

    try {
      await apiFetch("/missing", "token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(404);
    }
  });

  it("throws ApiError with session expired message on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Unauthorized", { status: 401 }),
    );

    try {
      await apiFetch("/me", "expired-token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(401);
      expect((err as ApiError).isAuthError).toBe(true);
      expect((err as ApiError).message).toContain("Session expired");
    }
  });

  it.each(["direct", "contract"])("clears the saved session on a %s request's 401", async (kind) => {
    saveToken("expired-token");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    const request = kind === "direct"
      ? apiFetch("/review", "expired-token")
      : contractFetch({ url: "/api/v1/review", method: "POST" }, { token: "expired-token" });

    await expect(request).rejects.toMatchObject({ status: 401 });
    expect(getSavedToken()).toBeNull();
  });

  it.each(["direct", "contract"])("preserves the 401 ApiError without a browser window on a %s request", async (kind) => {
    saveToken("expired-token");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("CustomEvent", undefined);
    try {
      const request = kind === "direct"
        ? apiFetch("/review", "expired-token")
        : contractFetch({ url: "/api/v1/review", method: "POST" }, { token: "expired-token" });

      await expect(request).rejects.toBeInstanceOf(ApiError);
      await expect(request).rejects.toMatchObject({
        status: 401,
        isAuthError: true,
        message: "Session expired. Please sign in again.",
      });
      expect(getSavedToken()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["direct", "contract"])("preserves a renewed saved session when an earlier %s request returns 401", async (kind) => {
    saveToken("earlier-token");
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const request = kind === "direct"
      ? apiFetch("/review", "earlier-token")
      : contractFetch({ url: "/api/v1/review", method: "POST" }, { token: "earlier-token" });
    saveToken("renewed-token");

    finish(new Response("Unauthorized", { status: 401 }));
    await expect(request).rejects.toMatchObject({ status: 401 });
    expect(getSavedToken()).toBe("renewed-token");
  });

  it.each(["<html>Request Entity Too Large</html>", JSON.stringify({ message: "backend_error" })])(
    "explains a 413 document limit regardless of the response body: %s", async (body) => {
      saveToken("valid-token");
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(body, { status: 413 }));

      await expect(apiFetch("/review", "valid-token")).rejects.toMatchObject({
        status: 413,
        message: "This document is too large. Try a smaller document or select a shorter section.",
      });
      expect(getSavedToken()).toBe("valid-token");
    },
  );

  it("throws ApiError with rate limit message on 429", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Rate limited", { status: 429 }),
    );

    try {
      await apiFetch("/review", "token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).isRateLimited).toBe(true);
    }
  });

  it("throws NetworkError on fetch failure", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));

    try {
      await apiFetch("/me", "token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(NetworkError);
      expect((err as NetworkError).message).toContain("Network request failed");
    }
  });

  it("re-throws AbortError without wrapping", async () => {
    const abort = new DOMException("Aborted", "AbortError");
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(abort);

    try {
      await apiFetch("/me", "token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBe(abort);
    }
  });
  it("does not expose raw response bodies for unexpected API errors", async () => {
    const internalDetails =
      "SECRET_INTERNAL_DETAIL: DatabaseError at /app/database.ts:82";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(internalDetails, {
        status: 500,
        statusText: "Internal Server Error",
      }),
    );

    try {
      await apiFetch("/review", "token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(500);
      expect((err as ApiError).message).not.toContain(internalDetails);
    }
  });

  it("converts invalid JSON in a successful response into an ApiError", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html>Proxy error</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    );

    try {
      await apiFetch("/review", "token");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(200);
      expect((err as ApiError).message).not.toContain("Proxy error");
    }
  });

  it.each([
    [
      "ACCOUNT_SUSPENDED",
      "account_suspended",
      "Your Elefant account is currently suspended. Visit elefant.legal or contact support for help.",
    ],
    [
      "ORG_SUSPENDED",
      "org_suspended",
      "Your Elefant account is currently suspended. Visit elefant.legal or contact support for help.",
    ],
    [
      "MFA_REQUIRED",
      "mfa_required",
      "Two-factor authentication is required for your account. Complete setup at elefant.legal, then sign in again.",
    ],
    [
      "TWO_FACTOR_REQUIRED",
      "two_factor_required",
      "Two-factor authentication is required for your account. Complete setup at elefant.legal, then sign in again.",
    ],
  ])("maps 403 %s (%s) to calm human-readable copy (#195)", async (code, reason, expectedMessage) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: true,
          statusCode: 403,
          statusMessage: "Forbidden",
          message: "Forbidden",
          data: {
            error: true,
            upstream_status: 403,
            code,
            message: "raw_internal_forbidden",
            detail: { reason },
          },
        }),
        { status: 403 },
      ),
    );

    await expect(apiFetch("/me", "valid-token")).rejects.toMatchObject({
      status: 403,
      message: expectedMessage,
      reason,
    });
  });

  it("uses calm human-readable copy for a bare 403 without a structured message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

    await expect(apiFetch("/review", "valid-token")).rejects.toMatchObject({
      status: 403,
      message: "You don't have access to this action. Check your account at elefant.legal.",
    });
  });
});

describe("contract drift checker", () => {
  // The checker runs as a child process twice; 5 s is not enough on a loaded gate host.
  it("rejects renamed contract and TypeScript fields", { timeout: 30_000 }, () => {
    // A bounded fixture of the checker inputs; always remove it after the check.
    const root = mkdtempSync(join(process.cwd(), ".contract-check-"));
    try {
      const files = [
        "scripts/check-contract-drift.mjs", "openapi.json", "src/types/api.ts",
        "src/api/jobs.ts", "src/api/clauses.ts", "src/api/mammoth.ts",
        "src/api/generated/client.ts",
      ];
      for (const file of files) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), readFileSync(join(process.cwd(), file)));
      }
      const check = () => spawnSync(process.execPath, [join(root, files[0]!)], { encoding: "utf8" });
      expect(check().status).toBe(0);

      const specPath = join(root, "openapi.json");
      const originalSpec = readFileSync(specPath, "utf8");
      writeFileSync(specPath, originalSpec.replaceAll('"accountType"', '"renamedAccountType"'));
      const contractDrift = check();
      expect(contractDrift.status).toBe(1);
      expect(contractDrift.stderr).toContain("MeOrg: manifest field(s) [accountType]");
      writeFileSync(specPath, originalSpec);

      const typesPath = join(root, "src/api/generated/client.ts");
      writeFileSync(typesPath, readFileSync(typesPath, "utf8").replace("accountType:", "renamedAccountType:"));
      const typeDrift = check();
      expect(typeDrift.status).toBe(1);
      expect(typeDrift.stderr).toContain("interface MeOrg fields");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
