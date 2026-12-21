// ABOUTME: Generic async job polling utility for Elefant API jobs.
// ABOUTME: Fetches the result on completion; stops immediately on failure or cancellation.

import type { Job, JobResult } from "@/types/api";
import { apiFetch, ApiError, NetworkError } from "@/api/client";

const POLL_INTERVAL_MS = 2_000;
const MAX_ATTEMPTS = 300;
const MAX_CONSECUTIVE_ERRORS = 3;

export interface PollProgress {
  attempt: number;
  elapsedMs: number;
  status?: Job["status"];
  message?: string;
}

export async function pollForResult(
  jobId: string,
  token: string,
  maxAttempts = MAX_ATTEMPTS,
  intervalMs = POLL_INTERVAL_MS,
  signal?: AbortSignal,
  onProgress?: (progress: PollProgress) => void,
): Promise<JobResult> {
  const startedAt = Date.now();
  let consecutiveErrors = 0;
  for (let i = 0; i < maxAttempts; i++) {
    signal?.throwIfAborted();
    let job: Job | undefined;
    try {
      job = await apiFetch<Job>(`/jobs/${jobId}`, token, { signal });
      consecutiveErrors = 0;
    } catch (error) {
      signal?.throwIfAborted();
      const transient = error instanceof NetworkError || (error instanceof ApiError && error.status >= 500);
      if (!transient || ++consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) throw error;
    }

    if (job?.status === "completed") {
      return apiFetch<JobResult>(`/jobs/${jobId}/result`, token, { signal });
    }

    if (job?.status === "failed") {
      throw new Error(job.error ?? "Job failed");
    }

    if (job?.status === "cancelled") {
      throw new Error(job.error ?? "Job cancelled");
    }

    onProgress?.({
      attempt: i + 1,
      elapsedMs: Date.now() - startedAt,
      status: job?.status,
      message: job?.progress?.msg,
    });

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, intervalMs);
      signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }

  throw new Error("Job timed out");
}
