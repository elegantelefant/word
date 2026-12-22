// ABOUTME: Builds the free-tier Gemini REST endpoint, talking to Google's API directly by default.
// ABOUTME: VITE_GEMINI_BASE_URL opts into a proxy; the user's key and document then go through that host.

export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

export function getGeminiBaseUrl(): string {
  const configured = import.meta.env.VITE_GEMINI_BASE_URL;
  return (configured ? configured : DEFAULT_GEMINI_BASE_URL).replace(/\/+$/, "");
}

export function geminiGenerateContentUrl(model: string): string {
  return `${getGeminiBaseUrl()}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}
