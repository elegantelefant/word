// ABOUTME: Elefant Files & Briefcases API client (list, versions, diff, presign upload/download, confirm).
// ABOUTME: Uses existing allowlisted /api/v4/api/v1/files* & /briefcases routes; binary transfers go directly to signed GCS URLs.

import { apiFetch, NetworkError } from "./client";
import { bytesToBase64 } from "@/lib/office-file";

export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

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

export interface UploadDocxOptions {
  filename: string;
  bytes: Uint8Array;
  briefcaseId?: string;
  versionOf?: string;
  baseVersionId?: string;
  contentType?: string;
}

/** Orchestrates presign -> direct GCS PUT -> confirm for a Word .docx upload. */
export async function uploadDocxFile(
  options: UploadDocxOptions,
  token: string,
  signal?: AbortSignal,
): Promise<{ fileId: string }> {
  const contentType = options.contentType ?? DOCX_MIME_TYPE;
  const presigned = await presignFileUpload(
    {
      filename: options.filename,
      contentType,
      briefcaseId: options.briefcaseId,
      versionOf: options.versionOf,
      baseVersionId: options.baseVersionId,
    },
    token,
    signal,
  );

  await uploadBytesToSignedUrl(presigned.uploadUrl, options.bytes, contentType, signal);
  await confirmFileUpload(presigned.fileId, token, {
    briefcaseId: options.briefcaseId,
    signal,
  });

  return { fileId: presigned.fileId };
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
