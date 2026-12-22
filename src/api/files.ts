// ABOUTME: Elefant Files & Briefcases API client (list, versions, diff, presign upload/download, confirm).
// ABOUTME: Uses existing allowlisted /api/v4/api/v1/files* & /briefcases routes; binary transfers go directly to signed GCS URLs.

import { API_URL, ApiError, apiFetch, NetworkError } from "./client";
import { bytesToBase64 } from "@/lib/office-file";
import { pollForResult } from "@/lib/polling";
import type { JobCreated, ReviewIssue, ReviewResponse } from "@/types/api";

export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const PDF_MIME_TYPE = "application/pdf";
export const EML_MIME_TYPE = "message/rfc822";

export function inferAttachmentContentType(filename: string, provided?: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".docx")) return DOCX_MIME_TYPE;
  if (lower.endsWith(".pdf")) return PDF_MIME_TYPE;
  if (lower.endsWith(".eml")) return EML_MIME_TYPE;
  return provided?.trim() || "application/octet-stream";
}

export function isNoTextLayerError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.reason === "no_text_layer") return true;
  return err.status === 422 && /no[_\s-]?text[_\s-]?layer/i.test(err.message);
}

export interface ElefantFile {
  id: string;
  filename: string;
  contentType?: string | null;
  sizeBytes?: number | null;
  status: string;
  failureReason?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  indexedAt?: string | null;
  version: number;
  versionGroupId?: string | null;
  usageCount?: number;
  diverged?: boolean;
}

export interface FilePresignRequest {
  filename: string;
  contentType?: string;
  briefcaseId?: string;
  versionOf?: string;
  baseVersionId?: string;
}

export interface FilePresignResponse {
  fileId: string;
  uploadUrl: string;
  storagePath?: string;
}

export interface FileDownloadResponse {
  id: string;
  downloadUrl: string;
  downloadUrls?: Record<string, string> | null;
}

export interface FilePreviewResponse {
  id: string;
  filename: string;
  text: string;
}

export interface FileDiffChange {
  earlierPassage: string;
  laterPassage: string;
  anchorStart: number;
  anchorEnd: number;
}

export interface FileDiffResponse {
  earlierId: string;
  earlierVersion: number;
  laterId: string;
  laterVersion: number;
  changes: FileDiffChange[];
}

export interface Briefcase {
  id: string;
  name: string;
  active?: boolean;
  pinned?: boolean;
  kind?: "research" | "matter" | "intake" | string;
  clientLabel?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

interface FileListResponse {
  files: ElefantFile[];
}

interface BriefcaseListResponse {
  briefcases: Briefcase[];
}

function assertSafeSignedUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Signed storage URL must use HTTPS.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Signed storage URL must use HTTPS.");
  }
  return parsed.toString();
}

export async function listFiles(token: string, signal?: AbortSignal): Promise<ElefantFile[]> {
  const res = await apiFetch<FileListResponse>("/files", token, { signal });
  return res.files ?? [];
}

export async function getFile(
  fileId: string,
  token: string,
  signal?: AbortSignal,
): Promise<ElefantFile> {
  return apiFetch<ElefantFile>(`/files/${encodeURIComponent(fileId)}`, token, { signal });
}

export async function listFileVersions(
  fileId: string,
  token: string,
  signal?: AbortSignal,
): Promise<ElefantFile[]> {
  const res = await apiFetch<FileListResponse>(
    `/files/${encodeURIComponent(fileId)}/versions`,
    token,
    { signal },
  );
  return res.files ?? [];
}

export async function getFileDiff(
  fileId: string,
  againstId: string,
  token: string,
  signal?: AbortSignal,
): Promise<FileDiffResponse> {
  const query = new URLSearchParams({ against: againstId }).toString();
  return apiFetch<FileDiffResponse>(
    `/files/${encodeURIComponent(fileId)}/diff?${query}`,
    token,
    { signal },
  );
}

export async function getFileDownloadUrl(
  fileId: string,
  token: string,
  signal?: AbortSignal,
): Promise<FileDownloadResponse> {
  return apiFetch<FileDownloadResponse>(
    `/files/${encodeURIComponent(fileId)}/download`,
    token,
    { signal },
  );
}

export async function getFilePreview(
  fileId: string,
  token: string,
  signal?: AbortSignal,
): Promise<FilePreviewResponse> {
  return apiFetch<FilePreviewResponse>(
    `/files/${encodeURIComponent(fileId)}/preview`,
    token,
    { signal },
  );
}

export async function presignFileUpload(
  request: FilePresignRequest,
  token: string,
  signal?: AbortSignal,
): Promise<FilePresignResponse> {
  const body: Record<string, string> = {
    filename: request.filename,
  };
  if (request.contentType) body.contentType = request.contentType;
  if (request.briefcaseId) body.briefcaseId = request.briefcaseId;
  if (request.versionOf) body.versionOf = request.versionOf;
  if (request.baseVersionId) body.baseVersionId = request.baseVersionId;

  return apiFetch<FilePresignResponse>("/files/presign", token, {
    method: "POST",
    body,
    signal,
  });
}

export async function confirmFileUpload(
  fileId: string,
  token: string,
  options: { briefcaseId?: string; signal?: AbortSignal } = {},
): Promise<void> {
  const body: Record<string, string> = { fileId };
  if (options.briefcaseId) body.briefcaseId = options.briefcaseId;

  await apiFetch<{ ok?: boolean }>("/files", token, {
    method: "POST",
    body,
    signal: options.signal,
  });
}

export async function listBriefcases(token: string, signal?: AbortSignal): Promise<Briefcase[]> {
  const res = await apiFetch<BriefcaseListResponse>("/briefcases", token, { signal });
  return res.briefcases ?? [];
}

export async function createBriefcase(
  name: string,
  token: string,
  options: { kind?: "research" | "matter" | "intake"; signal?: AbortSignal } = {},
): Promise<Briefcase> {
  const body: Record<string, string> = { name };
  if (options.kind) body.kind = options.kind;

  return apiFetch<Briefcase>("/briefcases", token, {
    method: "POST",
    body,
    signal: options.signal,
  });
}

/** Uploads raw bytes straight to a presigned GCS URL (no Elefant Bearer token attached). */
export async function uploadBytesToSignedUrl(
  uploadUrl: string,
  bytes: Uint8Array,
  contentType: string,
  signal?: AbortSignal,
): Promise<void> {
  const safeUrl = assertSafeSignedUrl(uploadUrl);
  let res: Response;
  try {
    res = await fetch(safeUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: new Uint8Array(bytes),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new NetworkError("File upload failed. Check your connection and try again.");
  }

  if (!res.ok) {
    throw new Error("File upload to storage failed. Please try again.");
  }
}

/** Downloads raw bytes straight from a presigned GCS URL (no Elefant Bearer token attached). */
export async function downloadBytesFromSignedUrl(
  downloadUrl: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const safeUrl = assertSafeSignedUrl(downloadUrl);
  let res: Response;
  try {
    res = await fetch(safeUrl, { method: "GET", signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new NetworkError("File download failed. Check your connection and try again.");
  }

  if (!res.ok) {
    throw new Error("Couldn't download the file from storage. Please try again.");
  }

  return new Uint8Array(await res.arrayBuffer());
}

export interface UploadFileOptions {
  filename: string;
  bytes: Uint8Array;
  contentType: string;
  briefcaseId?: string;
  versionOf?: string;
  baseVersionId?: string;
}

export interface UploadDocxOptions {
  filename: string;
  bytes: Uint8Array;
  briefcaseId?: string;
  versionOf?: string;
  baseVersionId?: string;
  contentType?: string;
}

/** Orchestrates presign -> direct GCS PUT (no Bearer token) -> confirm for any uploaded file (.docx, .pdf, .eml). */
export async function uploadFileBytes(
  options: UploadFileOptions,
  token: string,
  signal?: AbortSignal,
): Promise<{ fileId: string }> {
  const presigned = await presignFileUpload(
    {
      filename: options.filename,
      contentType: options.contentType,
      briefcaseId: options.briefcaseId,
      versionOf: options.versionOf,
      baseVersionId: options.baseVersionId,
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

/** Orchestrates presign -> direct GCS PUT -> confirm for a Word .docx upload. */
export async function uploadDocxFile(
  options: UploadDocxOptions,
  token: string,
  signal?: AbortSignal,
): Promise<{ fileId: string }> {
  return uploadFileBytes(
    {
      ...options,
      contentType: options.contentType ?? DOCX_MIME_TYPE,
    },
    token,
    signal,
  );
}

async function cancelReviewJob(jobId: string, token: string): Promise<void> {
  try {
    await fetch(`${API_URL}/jobs/${jobId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Best-effort cancellation must never mask the caller's abort state.
  }
}

/** Runs POST /review against an uploaded file ID and polls until completion. */
export async function reviewUploadedFile(
  fileId: string,
  token: string,
  options?: { instructions?: string; signal?: AbortSignal },
): Promise<ReviewResponse> {
  const signal = options?.signal;
  const body: Record<string, unknown> = { fileIds: [fileId] };
  if (options?.instructions) body.instructions = options.instructions;

  const job = await apiFetch<JobCreated>("/review", token, {
    method: "POST",
    body,
    signal,
  });

  let cancelSent = false;
  const sendCancel = () => {
    if (cancelSent) return;
    cancelSent = true;
    void cancelReviewJob(job.jobId, token);
  };

  if (signal?.aborted) {
    sendCancel();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", sendCancel, { once: true });

  try {
    const result = signal
      ? await pollForResult(job.jobId, token, undefined, undefined, signal)
      : await pollForResult(job.jobId, token);
    const payload = result.result;
    if (!payload || typeof payload !== "object") {
      throw new Error("Invalid review job result");
    }
    const summary = typeof payload.summary === "string" ? payload.summary : "";
    const issues = Array.isArray(payload.issues) ? (payload.issues as ReviewIssue[]) : [];
    return { summary, issues };
  } catch (err) {
    if (signal?.aborted) sendCancel();
    throw err;
  } finally {
    signal?.removeEventListener("abort", sendCancel);
  }
}

/** Fetches a presigned download URL, downloads the file bytes, and returns base64 for Office.js. */
export async function downloadFileAsBase64(
  fileId: string,
  token: string,
  signal?: AbortSignal,
): Promise<{ downloadUrl: string; bytes: Uint8Array; base64: string }> {
  const { downloadUrl } = await getFileDownloadUrl(fileId, token, signal);
  const bytes = await downloadBytesFromSignedUrl(downloadUrl, signal);
  return { downloadUrl, bytes, base64: bytesToBase64(bytes) };
}
