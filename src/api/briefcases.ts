// ABOUTME: Outlook Briefcases & attachment analysis API helpers (owned briefcases, .eml/attachment upload, fileIds review, preview citations).
// ABOUTME: Uses allowlisted /briefcases, /files*, /review, and /citations/check routes; direct GCS PUT never sends Bearer auth.

import type { JobCreated, ReviewResponse } from "@/types/api";
import { API_URL, ApiError, apiFetch } from "./client";
import { checkCitations, type CitationFinding } from "./citations";
import {
  confirmFileUpload,
  createBriefcase,
  getFilePreview,
  listBriefcases,
  presignFileUpload,
  uploadBytesToSignedUrl,
  type Briefcase,
} from "./files";
import { pollForResult } from "@/lib/polling";

export type { Briefcase };

export const EML_MIME_TYPE = "message/rfc822";

export class NoTextLayerError extends Error {
  constructor(
    message = "This PDF has no searchable text layer (it may be a scanned image). Elefant cannot check citations in it.",
  ) {
    super(message);
    this.name = "NoTextLayerError";
  }
}

export interface UploadBriefcaseFileOptions {
  filename: string;
  bytes: Uint8Array;
  contentType: string;
  briefcaseId?: string;
}

export interface SaveEmailAttachmentInput {
  filename: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface SaveEmailToBriefcaseOptions {
  emlFilename: string;
  emlBytes: Uint8Array;
  attachments?: SaveEmailAttachmentInput[];
  briefcaseId: string;
}

export interface SaveEmailToBriefcaseResult {
  emlFileId: string;
  attachmentFileIds: string[];
  failedAttachments: Array<{ filename: string; error: string }>;
}

/** Lists briefcases owned by the signed-in user (never /briefcases/shared-with-me). */
export async function listOwnedBriefcases(token: string, signal?: AbortSignal): Promise<Briefcase[]> {
  const briefcases = await listBriefcases(token, signal);
  return briefcases.filter((bc) => bc.active !== false);
}

/** Creates a new owned matter briefcase for saving Outlook correspondence. */
export async function createOwnedBriefcase(name: string, token: string, signal?: AbortSignal): Promise<Briefcase> {
  return createBriefcase(name, token, { kind: "matter", signal });
}

/** Uploads raw file bytes via presign -> direct GCS PUT (no Bearer token) -> confirm. */
export async function uploadFileToBriefcase(
  options: UploadBriefcaseFileOptions,
  token: string,
  signal?: AbortSignal,
): Promise<{ fileId: string }> {
  const presigned = await presignFileUpload(
    {
      filename: options.filename,
      contentType: options.contentType,
      briefcaseId: options.briefcaseId,
    },
    token,
    signal,
  );

  await uploadBytesToSignedUrl(presigned.uploadUrl, options.bytes, options.contentType, signal);
  await confirmFileUpload(presigned.fileId, token, {
    briefcaseId: options.briefcaseId,
    signal,
  });

  return { fileId: presigned.fileId };
}

/** Saves a CRLF-safe RFC-5322 .eml and optional attachments into an owned briefcase. */
export async function saveEmailToBriefcase(
  options: SaveEmailToBriefcaseOptions,
  token: string,
  signal?: AbortSignal,
): Promise<SaveEmailToBriefcaseResult> {
  const eml = await uploadFileToBriefcase(
    {
      filename: options.emlFilename,
      bytes: options.emlBytes,
      contentType: EML_MIME_TYPE,
      briefcaseId: options.briefcaseId,
    },
    token,
    signal,
  );

  const attachmentFileIds: string[] = [];
  const failedAttachments: Array<{ filename: string; error: string }> = [];

  for (const attachment of options.attachments ?? []) {
    if (signal?.aborted) signal.throwIfAborted();
    try {
      const uploaded = await uploadFileToBriefcase(
        {
          filename: attachment.filename,
          bytes: attachment.bytes,
          contentType: attachment.contentType,
          briefcaseId: options.briefcaseId,
        },
        token,
        signal,
      );
      attachmentFileIds.push(uploaded.fileId);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err;
      failedAttachments.push({
        filename: attachment.filename,
        error: err instanceof Error ? err.message : "Upload failed",
      });
    }
  }

  return {
    emlFileId: eml.fileId,
    attachmentFileIds,
    failedAttachments,
  };
}

async function cancelReviewJobBestEffort(jobId: string, token: string): Promise<void> {
  try {
    await fetch(`${API_URL}/jobs/${jobId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Best-effort cancellation must never mask the caller's abort state.
  }
}

/** Reviews uploaded attachment fileIds via POST /review -> job poll. */
export async function reviewUploadedFiles(
  fileIds: string[],
  token: string,
  options: { instructions?: string; signal?: AbortSignal } = {},
): Promise<ReviewResponse> {
  const body: Record<string, unknown> = { fileIds };
  if (options.instructions) body.instructions = options.instructions;

  const { signal } = options;
  const job = await apiFetch<JobCreated>("/review", token, { method: "POST", body, signal });

  let cancelSent = false;
  const sendCancel = () => {
    if (cancelSent) return;
    cancelSent = true;
    void cancelReviewJobBestEffort(job.jobId, token);
  };

  if (signal?.aborted) {
    sendCancel();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", sendCancel, { once: true });

  try {
    const result = signal !== undefined
      ? await pollForResult(job.jobId, token, undefined, undefined, signal)
      : await pollForResult(job.jobId, token);
    const payload = result.result as ReviewResponse | null | undefined;
    if (!payload || typeof payload.summary !== "string") {
      throw new Error("Invalid review job result");
    }
    return {
      summary: payload.summary,
      issues: Array.isArray(payload.issues) ? payload.issues : [],
    };
  } catch (err) {
    if (signal?.aborted) sendCancel();
    throw err;
  } finally {
    signal?.removeEventListener("abort", sendCancel);
  }
}

/** Fetches extracted text from GET /files/{id}/preview, surfacing 422 no_text_layer clearly. */
export async function getFilePreviewText(fileId: string, token: string, signal?: AbortSignal): Promise<string> {
  try {
    const preview = await getFilePreview(fileId, token, signal);
    const text = preview.text?.trim() ?? "";
    if (!text) {
      throw new NoTextLayerError("No extractable text was found in this file.");
    }
    return text;
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.status === 422 &&
      (err.reason === "no_text_layer" || /no_text_layer/i.test(err.message))
    ) {
      throw new NoTextLayerError();
    }
    throw err;
  }
}

/** Extracts text via GET /files/{id}/preview (handling 422 no_text_layer) and runs POST /citations/check. */
export async function checkUploadedFileCitations(
  fileId: string,
  token: string,
  signal?: AbortSignal,
): Promise<CitationFinding[]> {
  const text = await getFilePreviewText(fileId, token, signal);
  return checkCitations(text, token, signal);
}
