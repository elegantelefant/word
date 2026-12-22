// ABOUTME: Generic async job polling utility for Elefant API jobs.
// ABOUTME: Supports long-running reviews (up to 25 min), 202 result retries, 429 Retry-After backoff, and AbortSignal.

import type { Job, JobResult } from "@/types/api";
import { API_URL, ApiError, NetworkError, invalidateAuth } from "@/api/client";

export const POLL_INTERVAL_MS = 2_000;
export const MAX_POLL_INTERVAL_MS = 10_000;
export const MAX_ATTEMPTS = 300;
export const MAX_WALL_MS = 25 * 60_000;
const MAX_CONSECUTIVE_ERRORS = 3;
const MAX_RETRY_AFTER_MS = 60_000;

interface PollResponse<T> {
  status: number;
  data: T;
}

class RateLimitedError extends Error {
  constructor(
    public readonly apiError: ApiError,
    public readonly retryAfterMs: number | null,
  ) {
    super(apiError.message);
    this.name = "RateLimitedError";
  }
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(0, Number(trimmed) * 1_000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function nextBackoffMs(baseMs: number, attempt: number): number {
  if (baseMs < 1_000) return baseMs;
  return Math.min(Math.round(baseMs * Math.pow(1.5, Math.min(attempt, 5))), MAX_POLL_INTERVAL_MS);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

async function parseErrorEnvelope(res: Response): Promise<{ message: string; reason?: string }> {
  let message = res.status === 429
    ? "Too many requests. Please wait a moment."
    : "Something went wrong while contacting Elefant. Please try again.";
  let reason: string | undefined;

  try {
    const body: unknown = JSON.parse(await res.text());
    if (typeof body === "object" && body !== null) {
      const data = "data" in body && typeof body.data === "object" && body.data !== null
        ? body.data
        : undefined;
      const detail = data && "detail" in data && typeof data.detail === "object" && data.detail !== null
        ? data.detail
        : undefined;
      if (detail && "reason" in detail && typeof detail.reason === "string") {
        reason = detail.reason;
      }
      const showsBackendMessage = res.status < 500 || reason !== undefined;
      if (showsBackendMessage && data && "message" in data && typeof data.message === "string") {
        message = data.message;
      } else if (
        showsBackendMessage &&
        "message" in body &&
        typeof body.message === "string" &&
        !("statusMessage" in body && body.statusMessage === body.message)
      ) {
        message = body.message;
      }
    }
  } catch {
    // Non-JSON and unreadable bodies use the safe generic message.
  }

  return { message, reason };
}

async function pollFetch<T>(path: string, token: string, signal?: AbortSignal): Promise<PollResponse<T>> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: "GET",
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
      },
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
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("Retry-After"));
      const { message, reason } = await parseErrorEnvelope(res);
      throw new RateLimitedError(new ApiError(429, message, reason), retryAfterMs);
    }
    const { message, reason } = await parseErrorEnvelope(res);
    throw new ApiError(res.status, message, reason);
  }

  const text = await res.text();
  try {
    return { status: res.status, data: JSON.parse(text) as T };
  } catch {
    throw new ApiError(res.status, "Elefant returned an invalid response. Please try again.");
  }
}

export async function pollForResult(
  jobId: string,
  token: string,
  maxAttempts = MAX_ATTEMPTS,
  intervalMs = POLL_INTERVAL_MS,
  signal?: AbortSignal,
  onProgress?: (elapsedMs: number) => void,
): Promise<JobResult> {
  const startedAt = Date.now();
  let consecutiveErrors = 0;
  let rateLimitRetries = 0;
  let lastRateLimitError: ApiError | null = null;
  let completed = false;

  for (let i = 0; i < maxAttempts; i++) {
    signal?.throwIfAborted();
    const elapsedMs = Date.now() - startedAt;
    onProgress?.(elapsedMs);
    if (i > 0 && elapsedMs >= MAX_WALL_MS) {
      if (lastRateLimitError) throw lastRateLimitError;
      throw new Error("Job timed out");
    }

    let delayMs = nextBackoffMs(intervalMs, i);
    let shouldSleep = false;

    if (!completed) {
      try {
        const { data: job } = await pollFetch<Job>(`/jobs/${jobId}`, token, signal);
        consecutiveErrors = 0;
        rateLimitRetries = 0;
        lastRateLimitError = null;

        if (job.status === "failed") {
          throw new Error(job.error ?? "Job failed");
        }
        if (job.status === "cancelled") {
          throw new Error(job.error ?? "Job cancelled");
        }
        if (job.status === "completed") {
          completed = true;
        } else {
          shouldSleep = true;
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof RateLimitedError) {
          consecutiveErrors = 0;
          rateLimitRetries++;
          lastRateLimitError = error.apiError;
          if (i + 1 >= maxAttempts) throw error.apiError;
          delayMs = error.retryAfterMs !== null
            ? Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS)
            : Math.min(intervalMs * Math.pow(2, Math.min(rateLimitRetries - 1, 4)), MAX_POLL_INTERVAL_MS);
          shouldSleep = true;
        } else {
          const transient = error instanceof NetworkError || (error instanceof ApiError && error.status >= 500);
          if (!transient || ++consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) throw error;
          shouldSleep = true;
        }
      }
    }

    if (completed) {
      try {
        const { status, data } = await pollFetch<JobResult>(`/jobs/${jobId}/result`, token, signal);
        consecutiveErrors = 0;
        rateLimitRetries = 0;
        lastRateLimitError = null;

        if (status === 202) {
          // Result is still materialising — retry on next poll tick rather than failing with null result.
          shouldSleep = true;
        } else {
          onProgress?.(Date.now() - startedAt);
          return data;
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof RateLimitedError) {
          consecutiveErrors = 0;
          rateLimitRetries++;
          lastRateLimitError = error.apiError;
          if (i + 1 >= maxAttempts) throw error.apiError;
          delayMs = error.retryAfterMs !== null
            ? Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS)
            : Math.min(intervalMs * Math.pow(2, Math.min(rateLimitRetries - 1, 4)), MAX_POLL_INTERVAL_MS);
          shouldSleep = true;
        } else {
          const transient = error instanceof NetworkError || (error instanceof ApiError && error.status >= 500);
          if (!transient || ++consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) throw error;
          shouldSleep = true;
        }
      }
    }

    if (shouldSleep) {
      if (i + 1 >= maxAttempts) break;
      const remainingMs = MAX_WALL_MS - (Date.now() - startedAt);
      if (remainingMs <= 0) break;
      await sleep(Math.min(delayMs, remainingMs), signal);
    }
  }

  if (lastRateLimitError) throw lastRateLimitError;
  throw new Error("Job timed out");
}
