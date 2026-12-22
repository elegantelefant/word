// ABOUTME: Tests that runReview surfaces what actually happened from Gemini REST errors.
// ABOUTME: Exercises src/lib/agent.ts directly against stubbed Google API error payloads.

import { describe, it, expect, afterEach, vi } from "vitest";

/** Stubs global fetch to return Google's JSON error body with the given HTTP status. */
function stubGoogleError(code: number, message: string, status: string) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    JSON.stringify({ error: { code, message, status } }),
    { status: code, headers: { "Content-Type": "application/json" } },
  )));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runReview error messages", () => {
  it("maps a 400 'API key' error to a Settings-pointing message", async () => {
    stubGoogleError(400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT");
    const { runReview } = await import("@/lib/agent");

    await expect(runReview("bad-key", "gemini-2.5-flash", "Review this contract clause please.")).rejects.toThrow(
      "Your Gemini API key wasn't accepted. Check it in Settings.",
    );
  });

  it("maps a 429 to a usage-limit message", async () => {
    stubGoogleError(429, "Resource has been exhausted (e.g. check quota).", "RESOURCE_EXHAUSTED");
    const { runReview } = await import("@/lib/agent");

    await expect(runReview("key", "gemini-2.5-flash", "Review this contract clause please.")).rejects.toThrow(
      "Gemini's usage limit was reached. Try again in a little while.",
    );
  });

  it("maps a 404 to a message that says the model is no longer offered (#71)", async () => {
    stubGoogleError(404, "models/gemini-2.5-flash is not found for API version v1beta, or is not supported for generateContent.", "NOT_FOUND");
    const { runReview } = await import("@/lib/agent");

    await expect(runReview("key", "gemini-2.5-flash", "Review this contract clause please.")).rejects.toThrow(
      "Gemini no longer offers this model. Choose another model in Settings.",
    );
  });

  it("leaves the code out of the generic message when there is none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: { message: "The model returned no answer." } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )));
    const { runReview } = await import("@/lib/agent");

    await expect(runReview("key", "gemini-2.5-flash", "Review this contract clause please.")).rejects.toThrow(
      /^Gemini returned an error\. Try again\.$/,
    );
  });

  it("maps an unrecognised code to a generic message naming the code", async () => {
    stubGoogleError(500, "Internal error.", "INTERNAL");
    const { runReview } = await import("@/lib/agent");

    await expect(runReview("key", "gemini-2.5-flash", "Review this contract clause please.")).rejects.toThrow(
      "Gemini returned an error (code 500). Try again.",
    );
  });
});
