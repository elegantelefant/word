// ABOUTME: Unit tests for src/api/clauses.ts draftClause ephemeral flag and abort signal support.
// ABOUTME: Verifies default drafting omits ephemeral while Outlook replies send ephemeral: true.

import { describe, it, expect, vi, afterEach } from "vitest";
import { draftClause } from "@/api/clauses";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("draftClause", () => {
  it("omits ephemeral by default when drafting a Word clause", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ jobId: "j1", pollUrl: "/jobs/j1", status: "queued" }))
      .mockResolvedValueOnce(json({ id: "j1", type: "draft", status: "completed", createdAt: "2026-12-22" }))
      .mockResolvedValueOnce(json({ id: "j1", status: "completed", result: { jobType: "draft", draft: "Clause text." } }));

    const result = await draftClause("Payment clause", "Contract context", "tok-1");
    expect(result).toBe("Clause text.");
    const sent = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(sent).toEqual({ prompt: "Payment clause", supplementContext: "Contract context" });
    expect("ephemeral" in sent).toBe(false);
  });

  it("sends ephemeral: true when requested for Outlook replies", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ jobId: "j2", pollUrl: "/jobs/j2", status: "queued" }))
      .mockResolvedValueOnce(json({ id: "j2", type: "draft", status: "completed", createdAt: "2026-12-22" }))
      .mockResolvedValueOnce(json({ id: "j2", status: "completed", result: { jobType: "draft", draft: "Reply text." } }));

    const result = await draftClause("Reply prompt", "Thread body", "tok-1", { ephemeral: true });
    expect(result).toBe("Reply text.");
    const sent = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(sent).toEqual({
      prompt: "Reply prompt",
      supplementContext: "Thread body",
      ephemeral: true,
    });
  });

  it("propagates abort signal to fetch", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));

    await expect(
      draftClause("Reply prompt", "Thread", "tok-1", { ephemeral: true, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
