// ABOUTME: Base HTTP client for Elefant API with auth header injection.
// ABOUTME: Handles network errors, token expiry (401), and rate limiting.

export const API_URL = import.meta.env.VITE_API_URL || "https://elefant.legal/api/v4/api/v1";

// Keep the Orval mutator self-contained: generation inspects this file in isolation.
const TOKEN_KEY = "elefant_token";
let memoryToken: string | null = null;

function scrubLegacyLocalStorageToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // A host may block localStorage; scrubbing must never throw.
  }
}

export function getSavedToken(): string | null {
  scrubLegacyLocalStorageToken();
  if (memoryToken !== null) return memoryToken;
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  scrubLegacyLocalStorageToken();
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    memoryToken = null;
  } catch {
    // A host may block storage (Safari ITP, Firefox ETP, Private Mode); keep the token for this session.
    memoryToken = token;
  }
}

export function clearToken(): void {
  memoryToken = null;
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // A host may block storage; clearing in-memory auth must still succeed.
  }
  scrubLegacyLocalStorageToken();
}

// The HTTP client can expire a session from any endpoint, including while /me is pending.
const AUTH_EXPIRED_EVENT = "elefant:auth-expired";

export function invalidateAuth(token: string): void {
  const saved = getSavedToken();
  // A late 401 belongs to the token sent with that request, not a later sign-in.
  if (saved !== null && saved !== token) return;
  if (saved !== null) clearToken();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<string>(AUTH_EXPIRED_EVENT, { detail: token }));
  }
}

export function onAuthExpired(listener: (token: string) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<string>).detail);
  window.addEventListener(AUTH_EXPIRED_EVENT, handle);
  return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handle);
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public reason?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isAuthError(): boolean {
    return this.status === 401;
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }
}

export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

function forbiddenAccountMessage(code?: string, reason?: string): string | null {
  const signal = `${code ?? ""} ${reason ?? ""}`;
  if (/suspend/i.test(signal)) {
    return "Your Elefant account is currently suspended. Visit elefant.legal or contact support for help.";
  }
  if (/mfa|two.?factor|2fa/i.test(signal)) {
    return "Two-factor authentication is required for your account. Complete setup at elefant.legal, then sign in again.";
  }
  return null;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export async function apiFetch<T>(path: string, token: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, headers = {}, signal } = options;

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      signal,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new NetworkError("Network request failed. Check your connection.");
  }

  if (!res.ok) {
    if (res.status === 401) {
      invalidateAuth(token);
      throw new ApiError(401, "Session expired. Please sign in again.");
    }

    if (res.status === 413) {
      throw new ApiError(413, "This document is too large. Try a smaller document or select a shorter section.");
    }

    // A plain 429 is the edge rate limiter; a quota refusal carries its own message and reason (#98).
    let message = res.status === 429
      ? "Too many requests. Please wait a moment."
      : res.status === 403
        ? "You don't have access to this action. Check your account at elefant.legal."
        : "Something went wrong while contacting Elefant. Please try again.";
    let reason: string | undefined;

    try {
      const body: unknown = JSON.parse(await res.text());

      if (typeof body === "object" && body !== null) {
        const data = "data" in body && typeof body.data === "object" && body.data !== null
          ? body.data
          : undefined;
        // Backend refusals arrive as an error envelope: the reason sits in data.detail (monorepo error_responses.py).
        const detail = data && "detail" in data && typeof data.detail === "object" && data.detail !== null
          ? data.detail
          : "detail" in body && typeof body.detail === "object" && body.detail !== null
            ? body.detail
            : undefined;

        if (detail && "reason" in detail && typeof detail.reason === "string") {
          reason = detail.reason;
        } else if ("reason" in body && typeof body.reason === "string") {
          reason = body.reason;
        }

        const code = data && "code" in data && typeof data.code === "string"
          ? data.code
          : "code" in body && typeof body.code === "string"
            ? body.code
            : undefined;

        const accountGateMessage = res.status === 403
          ? forbiddenAccountMessage(code, reason)
          : null;

        // Nitro copies statusMessage ("backend_error", "Too Many Requests") into the top-level message,
        // so the backend's own words in data win, and a top-level copy of statusMessage is no message.
        // A 5xx without a reason is the proxy's or the platform's own diagnostics: not for users.
        const showsBackendMessage = res.status < 500 || reason !== undefined;
        if (accountGateMessage !== null) {
          message = accountGateMessage;
        } else if (showsBackendMessage && data && "message" in data && typeof data.message === "string") {
          message = data.message;
        } else if (showsBackendMessage && "message" in body && typeof body.message === "string"
          && !("statusMessage" in body && body.statusMessage === body.message)) {
          message = body.message;
        }
      }
    } catch {
      // Non-JSON and unreadable bodies use the safe generic message.
    }

    console.error("Elefant API request failed", {
      path,
      status: res.status,
    });

    throw new ApiError(res.status, message, reason);
  }

  const text = await res.text();

  try {
    return JSON.parse(text) as T;
  } catch {
    console.error("Elefant API returned invalid JSON", {
      path,
      status: res.status,
    });

    throw new ApiError(
      res.status,
      "Elefant returned an invalid response. Please try again.",
    );
  }
}

/** Orval mutator: keep auth, errors and cancellation in the shared fetch wrapper. */
export function contractFetch<T>(
  config: { url: string; method: string; data?: unknown; params?: Record<string, unknown>; headers?: Record<string, string>; signal?: AbortSignal },
  options: { token: string; signal?: AbortSignal } | undefined,
): Promise<T> {
  if (!options?.token) throw new Error("An API token is required.");
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(config.params ?? {})) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const query = params.toString();
  // The contract describes the upstream v1 routes; API_URL is the versioned proxy.
  const path = config.url.replace(/^\/api\/v1(?=\/)/, "");
  return apiFetch<T>(`${path}${query ? `?${query}` : ""}`, options.token, {
    method: config.method,
    body: config.data,
    headers: config.headers,
    signal: options.signal ?? config.signal,
  });
}
