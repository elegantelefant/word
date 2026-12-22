// ABOUTME: Tests for the job polling utility (P0-2 & #188).
// ABOUTME: Verifies long-running ceiling, progress callbacks, 202 materialisation retries, 429 Retry-After backoff, and errors.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiError, NetworkError } from "@/api/client";
import { MAX_ATTEMPTS, MAX_WALL_MS, pollForResult } from "@/lib/polling";
import { listPlaybooks, reviewPaid } from "@/api/review";

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("pollForResult", () => {
  it("supports long-running jobs well beyond 120s and 600s (20-30 min ceiling)", () => {
    expect(MAX_ATTEMPTS).toBeGreaterThanOrEqual(300);
    expect(MAX_WALL_MS).toBeGreaterThanOrEqual(20 * 60_000);
    expect(MAX_WALL_MS).toBeLessThanOrEqual(30 * 60_000);
  });

  it("returns result when job completes", async () => {
    const jobResponse = { id: "j1", type: "review", status: "completed", createdAt: "2025-01-01" };
    const resultResponse = { id: "j1", status: "completed", result: { summary: "All good" } };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(jobResponse)))
      .mockResolvedValueOnce(new Response(JSON.stringify(resultResponse)));

    const result = await pollForResult("j1", "token", 5, 10);
    expect(result.result).toEqual({ summary: "All good" });
  });

  it("polls multiple times before completion and reports elapsed progress", async () => {
    const running = { id: "j1", type: "review", status: "running", createdAt: "2025-01-01" };
    const completed = { id: "j1", type: "review", status: "completed", createdAt: "2025-01-01" };
    const resultResponse = { id: "j1", status: "completed", result: { summary: "Done" } };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(running)))
      .mockResolvedValueOnce(new Response(JSON.stringify(running)))
      .mockResolvedValueOnce(new Response(JSON.stringify(completed)))
      .mockResolvedValueOnce(new Response(JSON.stringify(resultResponse)));

    const progress = vi.fn();
    const result = await pollForResult("j1", "token", 5, 10, undefined, progress);
    expect(result.result).toEqual({ summary: "Done" });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(progress).toHaveBeenCalled();
    expect(progress.mock.calls.every(([ms]) => typeof ms === "number" && ms >= 0)).toBe(true);
  });

  it("does not time out a review that runs for 10 minutes", async () => {
    vi.useFakeTimers();
    const running = { id: "j1", type: "review", status: "running", createdAt: "2025-01-01" };
    const completed = { id: "j1", type: "review", status: "completed", createdAt: "2025-01-01" };
    const resultResponse = { id: "j1", status: "completed", result: { summary: "Long review complete" } };

    const startedAt = Date.now();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/result")) return new Response(JSON.stringify(resultResponse));
      // Complete after 10 minutes (600,000ms)
      const done = Date.now() - startedAt >= 600_000;
      return new Response(JSON.stringify(done ? completed : running));
    });

    const elapsedSamples: number[] = [];
    const promise = pollForResult("j1", "token", undefined, undefined, undefined, (ms) => elapsedSamples.push(ms));
    await vi.advanceTimersByTimeAsync(620_000);
    const result = await promise;

    expect(result.result).toEqual({ summary: "Long review complete" });
    expect(Math.max(...elapsedSamples)).toBeGreaterThanOrEqual(600_000);
  });

  it("retries HTTP 202 result-materialisation on /jobs/{id}/result instead of treating {result: null} as terminal", async () => {
    const completed = { id: "j1", type: "review", status: "completed", createdAt: "2025-01-01" };
    const pending202 = { id: "j1", status: "completed", result: null };
    const ready200 = { id: "j1", status: "completed", result: { summary: "Materialised" } };

    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(completed), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(pending202), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(pending202), { status: 202 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(ready200), { status: 200 }));

    const result = await pollForResult("j1", "token", 6, 1);
    expect(result.result).toEqual({ summary: "Materialised" });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(String(fetchSpy.mock.calls[1]![0])).toContain("/jobs/j1/result");
    expect(String(fetchSpy.mock.calls[2]![0])).toContain("/jobs/j1/result");
    expect(String(fetchSpy.mock.calls[3]![0])).toContain("/jobs/j1/result");
  });

  it("throws on job failure", async () => {
    const failed = { id: "j1", type: "review", status: "failed", createdAt: "2025-01-01", error: "Boom" };

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify(failed)));

    await expect(pollForResult("j1", "token", 5, 10)).rejects.toThrow("Boom");
  });

  it.each([undefined, "Cancelled by the user"])("stops immediately on a cancelled job (%s)", async (error) => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "j1", status: "cancelled", error })),
    );
    const sleep = vi.spyOn(globalThis, "setTimeout");

    await expect(pollForResult("j1", "token", 1, 1)).rejects.toThrow(error ?? "Job cancelled");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("throws on timeout", async () => {
    const running = { id: "j1", type: "review", status: "running", createdAt: "2025-01-01" };

    vi.spyOn(globalThis, "fetch").mockImplementation(
      () => Promise.resolve(new Response(JSON.stringify(running))),
    );

    await expect(pollForResult("j1", "token", 2, 10)).rejects.toThrow("Job timed out");
  });
});

describe("pollForResult transient errors and 429 backoff", () => {
  const completed = { id: "j1", status: "completed" };
  const result = { id: "j1", status: "completed", result: { summary: "Recovered" } };

  it("survives two blips then succeeds", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(completed)))
      .mockResolvedValueOnce(new Response(JSON.stringify(result)));

    await expect(pollForResult("j1", "token", 6, 1)).resolves.toEqual(result);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each(["network", "server"])("throws after three consecutive %s errors", async (kind) => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      if (kind === "network") throw new TypeError("Offline");
      return new Response("Unavailable", { status: 503 });
    });

    await expect(pollForResult("j1", "token", 6, 1)).rejects.toBeInstanceOf(
      kind === "network" ? NetworkError : ApiError,
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("resets consecutive errors after a good poll", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "j1", status: "running" })))
      .mockRejectedValueOnce(new TypeError("Offline again"))
      .mockRejectedValueOnce(new TypeError("Offline again"))
      .mockResolvedValueOnce(new Response(JSON.stringify(completed)))
      .mockResolvedValueOnce(new Response(JSON.stringify(result)));

    await expect(pollForResult("j1", "token", 8, 1)).resolves.toEqual(result);
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it("throws immediately on 401 without retrying", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("Unauthorized", { status: 401 }));

    await expect(pollForResult("j1", "token", 6, 1)).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries HTTP 429 respecting Retry-After header and succeeds", async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Rate limited", { status: 429, headers: { "Retry-After": "3" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(completed)))
      .mockResolvedValueOnce(new Response(JSON.stringify(result)));

    const promise = pollForResult("j1", "token", 6, 1_000);
    // Still waiting during the 3s Retry-After window
    await vi.advanceTimersByTimeAsync(2_500);
    expect(fetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(600);
    await expect(promise).resolves.toEqual(result);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("retries HTTP 429 with exponential backoff when Retry-After is absent, then throws 429 if exhausted", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("Too many requests", { status: 429 }));

    await expect(pollForResult("j1", "token", 4, 1)).rejects.toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("throws immediately when a poll is aborted", async () => {
    const error = new DOMException("Aborted", "AbortError");
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(error);

    await expect(pollForResult("j1", "token", 6, 1)).rejects.toBe(error);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("reviewPaid cancellation & perspective/context wiring (P0-2, #188)", () => {
  it("sends perspective and context.playbook_id in POST /review and calls best-effort POST /jobs/{id}/cancel on abort", async () => {
    const controller = new AbortController();
    const calls: Array<{ url: string; method?: string; body?: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
      if (url.endsWith("/review")) {
        return new Response(JSON.stringify({ jobId: "j-cancel", status: "queued" }));
      }
      if (url.endsWith("/jobs/j-cancel/cancel")) {
        return new Response(JSON.stringify({ ok: true }));
      }
      if (url.endsWith("/jobs/j-cancel")) {
        controller.abort();
        throw new DOMException("Aborted", "AbortError");
      }
      return new Response("Not Found", { status: 404 });
    });

    await expect(
      reviewPaid("Contract text", "tok", "Focus on cap", { playbook_id: "pb-42" }, {
        perspective: "Buyer",
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    const reviewCall = calls.find((c) => c.url.endsWith("/review"))!;
    expect(JSON.parse(reviewCall.body!)).toEqual({
      text: "Contract text",
      instructions: "Focus on cap",
      context: { playbook_id: "pb-42" },
      perspective: "Buyer",
    });
    expect(calls.some((c) => c.url.endsWith("/jobs/j-cancel/cancel") && c.method === "POST")).toBe(true);
  });

  it("listPlaybooks returns playbooks on 200 and degrades cleanly to [] on 404 or network failure", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ playbooks: [{ id: "pb-1", name: "MSA" }] })))
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
      .mockRejectedValueOnce(new TypeError("Network down"));

    await expect(listPlaybooks("tok")).resolves.toEqual([{ id: "pb-1", name: "MSA", description: null }]);
    await expect(listPlaybooks("tok")).resolves.toEqual([]);
    await expect(listPlaybooks("tok")).resolves.toEqual([]);
  });
});
