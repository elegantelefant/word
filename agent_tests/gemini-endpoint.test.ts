// ABOUTME: Tests which host the free-tier Gemini client sends the key and document to.
// ABOUTME: Default is Google's own endpoint; VITE_GEMINI_BASE_URL is an explicit opt-in proxy.

import { describe, it, expect, afterEach, vi } from "vitest";
import { DEFAULT_MODEL } from "@/lib/models";

const GOOGLE_ENDPOINT = "https://generativelanguage.googleapis.com";
const PROXY_ENDPOINT = "https://proxy.example.test/google";

async function requestedGeminiUrl(): Promise<{ url: string; headers: HeadersInit | undefined }> {
  vi.resetModules();
  let capturedUrl = "";
  let capturedHeaders: HeadersInit | undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input instanceof Request ? input.url : input);
    capturedHeaders = init?.headers;
    return new Response(JSON.stringify({
      candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ summary: "Ok.", issues: [] }) }] } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const { runReview } = await import("@/lib/agent");
  await runReview("test-key", DEFAULT_MODEL, "Clause 1.");
  return { url: capturedUrl, headers: capturedHeaders };
}

describe("free-tier Gemini endpoint", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("goes direct to Google when no override is set", async () => {
    vi.stubEnv("VITE_GEMINI_BASE_URL", "");
    const { url, headers } = await requestedGeminiUrl();
    expect(url).toBe(`${GOOGLE_ENDPOINT}/v1beta/models/${DEFAULT_MODEL}:generateContent`);
    expect(headers).toMatchObject({ "x-goog-api-key": "test-key" });
  });

  it("goes through the proxy when VITE_GEMINI_BASE_URL is set", async () => {
    vi.stubEnv("VITE_GEMINI_BASE_URL", PROXY_ENDPOINT);
    const { url, headers } = await requestedGeminiUrl();
    expect(url).toBe(`${PROXY_ENDPOINT}/v1beta/models/${DEFAULT_MODEL}:generateContent`);
    expect(headers).toMatchObject({ "x-goog-api-key": "test-key" });
  });
});
