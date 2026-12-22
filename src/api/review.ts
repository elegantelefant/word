// ABOUTME: Review API — dispatches to ADK-JS agent in-browser (free) or Elefant API (paid).
// ABOUTME: Free tier uses Gemini via BYOK key; paid path creates a job, polls with progress, and cancels on abort.

import type { JobCreated, JobResult, ReviewRequest, ReviewResponse, ResearchRequest } from "@/types/api";
import { z } from "zod";
import { getJobResultResponse } from "@/api/generated/schemas";
import { API_URL, apiFetch } from "./client";
import { pollForResult } from "@/lib/polling";

// Find contracts by their discriminator so generated union ordering can change.
// Keep accepting older payloads without jobType and preserving future fields.
const resultContracts = getJobResultResponse.shape.result.unwrap().options[0].options;
function resultContract<T extends "review" | "research">(jobType: T) {
  const contract = resultContracts.find((schema): schema is Extract<
    typeof resultContracts[number], { shape: { jobType: z.ZodLiteral<T> } }
  > => schema.shape.jobType.value === jobType);
  if (!contract) throw new Error(`Missing ${jobType} job result contract`);
  return contract;
}
const reviewContract = resultContract("review");
const researchContract = resultContract("research");
const reviewResultSchema = reviewContract.extend({
  jobType: reviewContract.shape.jobType.optional(),
  issues: reviewContract.shape.issues.unwrap().element.passthrough().array().optional(),
}).passthrough();
const researchResultSchema = researchContract.extend({
  jobType: researchContract.shape.jobType.optional(),
}).passthrough();

function parseJobResult<T>(schema: z.ZodType<T>, payload: unknown, jobType: "review" | "research"): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new Error(`Invalid ${jobType} job result`);
  return parsed.data;
}

export interface FreeReviewResponse {
  summary: string;
  issues: {
    message: string;
    kind?: "risk" | "ambiguity" | "missing" | "style" | "other";
    location?: string | null;
    suggestion?: string | null;
  }[];
  // The model that answered: another listed one when the chosen model was busy (#115).
  answeredBy: string;
}

export interface FullAnalysisResult {
  review?: ReviewResponse;
  research?: { report: string };
}

export interface PlaybookSummary {
  id: string;
  name: string;
  description?: string | null;
}

export interface ReviewPaidOptions {
  perspective?: ReviewRequest["perspective"];
  signal?: AbortSignal;
  onProgress?: (elapsedMs: number) => void;
}

/** Fetches available playbooks for paid review; degrades cleanly to [] on 404, error, or empty list. */
export async function listPlaybooks(token: string, signal?: AbortSignal): Promise<PlaybookSummary[]> {
  try {
    const res = await fetch(`${API_URL}/playbooks`, {
      method: "GET",
      signal,
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    const payload: unknown = await res.json();
    const raw = Array.isArray(payload)
      ? payload
      : typeof payload === "object" && payload !== null
        ? ("playbooks" in payload && Array.isArray(payload.playbooks) ? payload.playbooks
          : "items" in payload && Array.isArray(payload.items) ? payload.items
          : "data" in payload && Array.isArray(payload.data) ? payload.data
          : [])
        : [];
    return raw
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => ({
        id: typeof item.id === "string" ? item.id : "",
        name: typeof item.name === "string" ? item.name : typeof item.title === "string" ? item.title : "",
        description: typeof item.description === "string" ? item.description : null,
      }))
      .filter((item) => item.id.length > 0 && item.name.length > 0);
  } catch {
    return [];
  }
}

/** Best-effort server-side job cancellation; never throws. */
export async function cancelJob(jobId: string, token: string): Promise<void> {
  try {
    await fetch(`${API_URL}/jobs/${jobId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Best-effort cancellation must never mask the caller's abort state.
  }
}

/** Free-tier review: runs ADK-JS agent in-browser with user's Gemini API key. */
export async function reviewFree(
  text: string,
  apiKey: string,
  model: string,
  instructions?: string,
  signal?: AbortSignal,
): Promise<FreeReviewResponse> {
  const { runReview } = await import("@/lib/agent");
  const result = await runReview(apiKey, model, text, instructions, signal);
  return {
    answeredBy: result.answeredBy,
    summary: result.summary,
    issues: result.issues.map((issue) => ({
      message: issue.message,
      kind: issue.kind,
      location: issue.location ?? null,
      suggestion: issue.suggestion ?? null,
    })),
  };
}

/** Paid-tier review: POST /review → poll job → get result (with best-effort cancel on abort). */
export async function reviewPaid(
  text: string,
  token: string,
  instructions?: string,
  context?: ReviewRequest["context"],
  options?: ReviewPaidOptions,
): Promise<ReviewResponse> {
  const body: ReviewRequest = {
    text,
    ...(instructions !== undefined ? { instructions } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(options?.perspective ? { perspective: options.perspective } : {}),
  };
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const job = await apiFetch<JobCreated>("/review", token, { method: "POST", body, signal });

  let cancelSent = false;
  const sendCancel = () => {
    if (cancelSent) return;
    cancelSent = true;
    void cancelJob(job.jobId, token);
  };

  if (signal?.aborted) {
    sendCancel();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", sendCancel, { once: true });

  try {
    const result = signal !== undefined || onProgress !== undefined
      ? await pollForResult(job.jobId, token, undefined, undefined, signal, onProgress)
      : await pollForResult(job.jobId, token);
    return parseJobResult(reviewResultSchema, result.result, "review");
  } catch (err) {
    if (signal?.aborted) sendCancel();
    throw err;
  } finally {
    signal?.removeEventListener("abort", sendCancel);
  }
}

/** Polls a job until completed, returns the result payload. */
export async function pollJobResult(
  jobId: string,
  token: string,
  signal?: AbortSignal,
  onProgress?: (elapsedMs: number) => void,
): Promise<JobResult> {
  return pollForResult(jobId, token, undefined, undefined, signal, onProgress);
}

/** Full analysis: fires parallel review + research jobs, polls both. */
export async function runFullAnalysis(text: string, token: string, signal?: AbortSignal): Promise<FullAnalysisResult> {
  const jobs = await Promise.allSettled([
    apiFetch<JobCreated>("/review", token, { method: "POST", body: { text }, signal }),
    apiFetch<JobCreated>("/research", token, {
      method: "POST",
      body: { question: `Analyze the following legal text and identify all legal risks, obligations, and key terms:\n\n${text}` } satisfies ResearchRequest,
      signal,
    }),
  ]);

  const pollCreatedJob = async (job: PromiseSettledResult<JobCreated>) => {
    if (job.status === "rejected") throw job.reason;
    let cancelSent = false;
    const sendCancel = () => {
      if (cancelSent) return;
      cancelSent = true;
      void cancelJob(job.value.jobId, token);
    };
    if (signal?.aborted) {
      sendCancel();
      signal.throwIfAborted();
    }
    signal?.addEventListener("abort", sendCancel, { once: true });
    try {
      return await pollForResult(job.value.jobId, token, undefined, undefined, signal);
    } catch (err) {
      if (signal?.aborted) sendCancel();
      throw err;
    } finally {
      signal?.removeEventListener("abort", sendCancel);
    }
  };
  const [reviewResult, researchResult] = await Promise.allSettled([
    pollCreatedJob(jobs[0]).then((result) => parseJobResult(reviewResultSchema, result.result, "review")),
    pollCreatedJob(jobs[1]).then((result) => parseJobResult(researchResultSchema, result.result, "research")),
  ]);

  const results: FullAnalysisResult = {};
  if (reviewResult.status === "fulfilled") {
    results.review = reviewResult.value;
  }
  if (researchResult.status === "fulfilled") {
    results.research = researchResult.value;
  }
  if (!results.review && !results.research && reviewResult.status === "rejected") {
    throw reviewResult.reason;
  }
  return results;
}
