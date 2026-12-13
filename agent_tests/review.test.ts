// ABOUTME: Tests for review API — verifies free-tier routes through ADK agent.
// ABOUTME: Tests paid-tier dispatches to Elefant API with job polling.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { reviewFree, reviewPaid } from "@/api/review";

beforeEach(() => {
  vi.restoreAllMocks();
});

vi.mock("@/lib/agent", () => ({
  runReview: vi.fn(),
}));

vi.mock("@/lib/polling", () => ({
  pollForResult: vi.fn(),
}));

describe("reviewFree", () => {
  it("calls runReview and maps result to ReviewResponse", async () => {
    const { runReview } = await import("@/lib/agent");
    vi.mocked(runReview).mockResolvedValueOnce({
      summary: "Contract looks solid.",
      issues: [
        { message: "Vague termination", kind: "ambiguity", location: "Section 3", suggestion: "Add specifics" },
        { message: "Missing indemnity", kind: "missing" },
      ],
    });

    const result = await reviewFree("test text", "AIza-test", "gemini-2.5-flash");

    expect(runReview).toHaveBeenCalledWith("AIza-test", "gemini-2.5-flash", "test text", undefined, undefined);
    expect(result.summary).toBe("Contract looks solid.");
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toEqual({
      message: "Vague termination",
      kind: "ambiguity",
      location: "Section 3",
      suggestion: "Add specifics",
    });
    expect(result.issues[1]).toEqual({
      message: "Missing indemnity",
      kind: "missing",
      location: null,
      suggestion: null,
    });
  });

  it("passes the cancel signal to runReview and reports which model answered", async () => {
    const { runReview } = await import("@/lib/agent");
    vi.mocked(runReview).mockResolvedValueOnce({ summary: "ok", issues: [], answeredBy: "gemini-3.8-flash" });
    const cancel = new AbortController();

    const result = await reviewFree("text", "key", "gemini-4-hydrogen", undefined, cancel.signal);

    expect({ signal: vi.mocked(runReview).mock.lastCall?.[4], answeredBy: result.answeredBy }).toEqual({ signal: cancel.signal, answeredBy: "gemini-3.8-flash" });
  });

  it("passes custom instructions to runReview", async () => {
    const { runReview } = await import("@/lib/agent");
    vi.mocked(runReview).mockResolvedValueOnce({ summary: "ok", issues: [] });

    await reviewFree("text", "key", "model", "Focus on IP");

    expect(runReview).toHaveBeenCalledWith("key", "model", "text", "Focus on IP", undefined);
  });

  it("propagates agent errors", async () => {
    const { runReview } = await import("@/lib/agent");
    vi.mocked(runReview).mockRejectedValueOnce(new Error("API key invalid"));

    await expect(reviewFree("text", "bad-key", "model")).rejects.toThrow("API key invalid");
  });
});

describe("reviewPaid", () => {
  it("finds review and research contracts by jobType when the union is reordered", async () => {
    vi.resetModules();
    vi.doMock("@/api/generated/schemas", async (importOriginal) => {
      const original = await importOriginal<typeof import("@/api/generated/schemas")>();
      const { z } = await import("zod");
      const options = original.getJobResultResponse.shape.result.unwrap().options[0].options;
      return { ...original, getJobResultResponse: original.getJobResultResponse.extend({
        result: z.union([z.union([...options].reverse()), z.null()]).optional(),
      }) };
    });
    try {
      const api = await import("@/api/review");
      const { pollForResult } = await import("@/lib/polling");
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ jobId: "j1" })));
      const review = { jobType: "review" as const, summary: "Reviewed", issues: [{ title: "Notice", targetQuote: "Immediately", replacement: "After 30 days" }], clauseDeviations: [{ clauseName: "Notice", rationale: "Too short" }] };
      const research = { jobType: "research" as const, report: "Researched" };
      vi.mocked(pollForResult)
        .mockResolvedValueOnce({ id: "j1", status: "completed", result: review })
        .mockResolvedValueOnce({ id: "j1", status: "completed", result: review })
        .mockResolvedValueOnce({ id: "j1", status: "completed", result: research });
      await expect(api.reviewPaid("text", "token")).resolves.toEqual(review);
      await expect(api.runFullAnalysis("text", "token")).resolves.toEqual({ review, research });
    } finally {
      vi.doUnmock("@/api/generated/schemas");
      vi.resetModules();
    }
  });

  it("creates job and polls for result", async () => {
    const { pollForResult } = await import("@/lib/polling");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ jobId: "j1" })),
    );
    vi.mocked(pollForResult).mockResolvedValueOnce({
      id: "j1",
      status: "completed",
      result: { summary: "Reviewed.", issues: [] },
    });

    const result = await reviewPaid("text", "token-123");

    expect(fetch).toHaveBeenCalled();
    expect(pollForResult).toHaveBeenCalledWith("j1", "token-123");
    expect(result.summary).toBe("Reviewed.");
  });
});
