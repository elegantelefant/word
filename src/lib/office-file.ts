// ABOUTME: Platform-safe Word document pull/push helpers over Office.js.
// ABOUTME: Uses 65_536B slices on iPad (4_194_304B Desktop/Web), closes handles in finally, and branches Desktop vs Web pull.

export const IPAD_SLICE_SIZE = 65_536;
export const DEFAULT_SLICE_SIZE = 4_194_304;

export type WordHostPlatform = "desktop" | "web" | "ipad" | "unsupported";

export interface PullCapabilities {
  platform: WordHostPlatform;
  canCreateDocument: boolean;
  canInsertIntoDocument: boolean;
  warnsUnknownTrackedChanges: boolean;
}

interface OfficeSlice {
  data: unknown;
  size?: number;
}

interface OfficeFileHandle {
  size: number;
  sliceCount: number;
  getSliceAsync: (
    sliceIndex: number,
    callback: (result: OfficeAsyncResult<OfficeSlice>) => void,
  ) => void;
  closeAsync: (callback?: (result: OfficeAsyncResult<void>) => void) => void;
}

interface OfficeAsyncResult<T> {
  status: string;
  value?: T;
  error?: { message?: string };
}

function isSucceeded(status: string): boolean {
  const succeeded = typeof Office !== "undefined" ? Office.AsyncResultStatus?.Succeeded : undefined;
  return status === succeeded || status === "succeeded";
}

function isDocumentReadOnly(): boolean {
  return typeof Office !== "undefined" &&
    Office.context?.document?.mode !== undefined &&
    Office.context.document.mode === Office.DocumentMode?.ReadOnly;
}

export function detectWordPlatform(): WordHostPlatform {
  if (typeof Office === "undefined" || typeof Word === "undefined") {
    return "unsupported";
  }

  const platform = Office.context?.platform as unknown;
  const platformTypes = Office.PlatformType as Record<string, unknown> | undefined;

  if (platform === platformTypes?.iOS || platform === "iOS") {
    return "ipad";
  }
  if (platform === platformTypes?.OfficeOnline || platform === "OfficeOnline") {
    return "web";
  }
  if (
    platform === platformTypes?.PC ||
    platform === platformTypes?.Mac ||
    platform === "PC" ||
    platform === "Mac"
  ) {
    return "desktop";
  }

  if (typeof navigator !== "undefined" && /iPad|iPhone|iPod/i.test(navigator.userAgent)) {
    return "ipad";
  }
  return "desktop";
}

export function getCompressedSliceSize(platform: WordHostPlatform = detectWordPlatform()): number {
  return platform === "ipad" ? IPAD_SLICE_SIZE : DEFAULT_SLICE_SIZE;
}

export function getPullCapabilities(): PullCapabilities {
  const platform = detectWordPlatform();
  if (platform === "unsupported") {
    return {
      platform,
      canCreateDocument: false,
      canInsertIntoDocument: false,
      warnsUnknownTrackedChanges: false,
    };
  }

  const hasWordApi13 = typeof Office !== "undefined" &&
    !!Office.context?.requirements?.isSetSupported("WordApi", "1.3");

  return {
    platform,
    canCreateDocument: platform === "desktop" && hasWordApi13,
    canInsertIntoDocument: !isDocumentReadOnly(),
    warnsUnknownTrackedChanges: platform === "web",
  };
}

export function getCurrentDocumentName(): string {
  const rawUrl = typeof Office !== "undefined" ? Office.context?.document?.url : undefined;
  if (!rawUrl || typeof rawUrl !== "string") return "Document.docx";

  const withoutQuery = rawUrl.split(/[?#]/, 1)[0] ?? "";
  const segments = withoutQuery.split(/[/\\]/).filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return "Document.docx";

  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    // Keep raw segment if percent-encoding is malformed.
  }

  const cleaned = decoded.replace(/[\u0000-\u001f]/g, "").trim();
  if (!cleaned) return "Document.docx";
  return cleaned.toLowerCase().endsWith(".docx") ? cleaned : `${cleaned}.docx`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function normalizeSliceData(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Uint8Array.from(data as number[]);
  if (typeof data === "string") return base64ToBytes(data);
  throw new Error("Word returned an unexpected document slice format.");
}

function openCompressedFileHandle(sliceSize: number): Promise<OfficeFileHandle> {
  return new Promise((resolve, reject) => {
    const doc = Office.context?.document as unknown as {
      getFileAsync?: (
        fileType: unknown,
        options: { sliceSize: number },
        callback: (result: OfficeAsyncResult<OfficeFileHandle>) => void,
      ) => void;
    } | undefined;

    if (!doc?.getFileAsync) {
      reject(new Error("Saving the current document requires Microsoft Word: open Elefant from the Word ribbon."));
      return;
    }

    const fileType = Office.FileType?.Compressed ?? "compressed";
    doc.getFileAsync(fileType, { sliceSize }, (result) => {
      if (isSucceeded(result.status) && result.value) {
        resolve(result.value);
      } else {
        reject(new Error(result.error?.message || "Couldn't read the current Word document."));
      }
    });
  });
}

function readSlice(file: OfficeFileHandle, index: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    file.getSliceAsync(index, (result) => {
      if (isSucceeded(result.status) && result.value !== undefined) {
        try {
          resolve(normalizeSliceData(result.value.data));
        } catch (err) {
          reject(err);
        }
      } else {
        reject(new Error(result.error?.message || `Couldn't read slice ${index + 1} of the document.`));
      }
    });
  });
}

function closeOfficeFile(file: OfficeFileHandle): Promise<void> {
  return new Promise((resolve) => {
    try {
      file.closeAsync(() => {
        // Always resolve: never mask a primary read error with a secondary close failure.
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

/** Reads the active Word document as compressed .docx bytes, always closing the handle in finally. */
export async function readCurrentDocxBytes(): Promise<Uint8Array> {
  const platform = detectWordPlatform();
  if (platform === "unsupported") {
    throw new Error("Saving the current document requires Microsoft Word: open Elefant from the Word ribbon.");
  }

  const sliceSize = getCompressedSliceSize(platform);
  const file = await openCompressedFileHandle(sliceSize);

  try {
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    for (let i = 0; i < file.sliceCount; i++) {
      const chunk = await readSlice(file, i);
      chunks.push(chunk);
      totalLength += chunk.byteLength;
    }

    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } finally {
    await closeOfficeFile(file);
  }
}

/** Opens a base64 .docx in a new Desktop Word window (requires Desktop + WordApi 1.3). */
export async function openDocxInNewDocument(base64: string): Promise<void> {
  const capabilities = getPullCapabilities();
  if (capabilities.platform === "unsupported") {
    throw new Error("Opening a document requires Microsoft Word: open Elefant from the Word ribbon.");
  }
  if (capabilities.platform !== "desktop") {
    throw new Error("Opening a new document window is only supported in Desktop Word.");
  }
  if (!capabilities.canCreateDocument) {
    throw new Error("Opening a new document requires a newer version of Desktop Word (WordApi 1.3).");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (Word as any).run(async (ctx: any) => {
    const doc = ctx.application.createDocument(base64);
    doc.open();
    await ctx.sync();
  });
}

/** Inserts a base64 .docx into the active document (used on Word Web / iPad after explicit confirmation). */
export async function insertDocxIntoCurrentDocument(
  base64: string,
  location: "replace" | "end" = "replace",
): Promise<void> {
  if (detectWordPlatform() === "unsupported") {
    throw new Error("Inserting a document requires Microsoft Word: open Elefant from the Word ribbon.");
  }
  if (isDocumentReadOnly()) {
    throw new Error("This document is read-only. Switch to editing mode to insert a document.");
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (Word as any).run(async (ctx: any) => {
    const insertLocation = location === "replace" ? Word.InsertLocation.replace : Word.InsertLocation.end;
    ctx.document.body.insertFileFromBase64(base64, insertLocation);
    await ctx.sync();
  });
}

/** Triggers a direct browser download from a presigned HTTPS URL. */
export function triggerBrowserDownload(downloadUrl: string, filename: string): void {
  let parsed: URL;
  try {
    parsed = new URL(downloadUrl);
  } catch {
    throw new Error("Download URL must use HTTPS.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Download URL must use HTTPS.");
  }

  const link = document.createElement("a");
  link.href = parsed.toString();
  link.download = filename;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}
