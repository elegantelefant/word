// ABOUTME: Unit tests for src/lib/office-file.ts (chunked getFileAsync push + Desktop/Web/iPad pull branching).
// ABOUTME: Pins iPad 65_536B vs Desktop/Web 4_194_304B slices, mandatory closeAsync() in finally, and pull capabilities.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_SLICE_SIZE,
  IPAD_SLICE_SIZE,
  bytesToBase64,
  detectWordPlatform,
  getCompressedSliceSize,
  getCurrentDocumentName,
  getPullCapabilities,
  insertDocxIntoCurrentDocument,
  openDocxInNewDocument,
  readCurrentDocxBytes,
  triggerBrowserDownload,
} from "@/lib/office-file";

type AsyncCallback<T> = (result: { status: string; value?: T; error?: { message: string } }) => void;

interface MockOfficeOptions {
  platform?: string;
  wordApi13?: boolean;
  readOnly?: boolean;
  documentUrl?: string;
  slices?: Array<number[] | Uint8Array | string | Error>;
  getFileError?: string;
  closeError?: string;
}

function setupOfficeMock(options: MockOfficeOptions = {}) {
  const closeAsync = vi.fn((cb?: AsyncCallback<void>) => {
    if (options.closeError) {
      cb?.({ status: "failed", error: { message: options.closeError } });
    } else {
      cb?.({ status: "succeeded" });
    }
  });

  const slices = options.slices ?? [[80, 75, 3, 4]];
  const getSliceAsync = vi.fn((index: number, cb: AsyncCallback<{ data: unknown; size: number }>) => {
    const entry = slices[index];
    if (entry instanceof Error) {
      cb({ status: "failed", error: { message: entry.message } });
    } else {
      cb({ status: "succeeded", value: { data: entry, size: Array.isArray(entry) ? entry.length : 0 } });
    }
  });

  const fileHandle = {
    size: slices.length,
    sliceCount: slices.length,
    getSliceAsync,
    closeAsync,
  };

  const getFileAsync = vi.fn(
    (_fileType: unknown, _opts: { sliceSize?: number }, cb: AsyncCallback<typeof fileHandle>) => {
      if (options.getFileError) {
        cb({ status: "failed", error: { message: options.getFileError } });
      } else {
        cb({ status: "succeeded", value: fileHandle });
      }
    },
  );

  const openSpy = vi.fn();
  const createDocumentSpy = vi.fn(() => ({ open: openSpy }));
  const insertFileFromBase64Spy = vi.fn();
  const syncSpy = vi.fn(async () => {});

  vi.stubGlobal("Office", {
    FileType: { Compressed: "compressed" },
    AsyncResultStatus: { Succeeded: "succeeded", Failed: "failed" },
    PlatformType: { PC: "PC", Mac: "Mac", OfficeOnline: "OfficeOnline", iOS: "iOS" },
    DocumentMode: { ReadOnly: "readOnly", ReadWrite: "readWrite" },
    context: {
      platform: options.platform ?? "PC",
      document: {
        url: options.documentUrl ?? "",
        mode: options.readOnly ? "readOnly" : "readWrite",
        getFileAsync,
      },
      requirements: {
        isSetSupported: vi.fn((set: string, version: string) => {
          if (set === "WordApi" && version === "1.3") return options.wordApi13 ?? true;
          return true;
        }),
      },
    },
  });

  vi.stubGlobal("Word", {
    InsertLocation: { replace: "Replace", end: "End" },
    run: vi.fn(async (cb: (ctx: unknown) => Promise<unknown>) =>
      cb({
        application: { createDocument: createDocumentSpy },
        document: { body: { insertFileFromBase64: insertFileFromBase64Spy } },
        sync: syncSpy,
      }),
    ),
  });

  return {
    getFileAsync,
    getSliceAsync,
    closeAsync,
    createDocumentSpy,
    openSpy,
    insertFileFromBase64Spy,
    syncSpy,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform detection and pull capabilities", () => {
  it("detects unsupported outside Word", () => {
    expect(detectWordPlatform()).toBe("unsupported");
    expect(getPullCapabilities()).toEqual({
      platform: "unsupported",
      canCreateDocument: false,
      canInsertIntoDocument: false,
      warnsUnknownTrackedChanges: false,
    });
  });

  it("detects Desktop (PC and Mac) with WordApi 1.3 and 4 MiB slices", () => {
    setupOfficeMock({ platform: "PC", wordApi13: true });
    expect(detectWordPlatform()).toBe("desktop");
    expect(getCompressedSliceSize()).toBe(DEFAULT_SLICE_SIZE);
    expect(DEFAULT_SLICE_SIZE).toBe(4_194_304);
    expect(getPullCapabilities()).toEqual({
      platform: "desktop",
      canCreateDocument: true,
      canInsertIntoDocument: true,
      warnsUnknownTrackedChanges: false,
    });

    setupOfficeMock({ platform: "Mac", wordApi13: false });
    expect(detectWordPlatform()).toBe("desktop");
    expect(getPullCapabilities().canCreateDocument).toBe(false);
  });

  it("detects Word Web with 4 MiB slices, no createDocument, and Unknown tracked-changes warning", () => {
    setupOfficeMock({ platform: "OfficeOnline", wordApi13: true });
    expect(detectWordPlatform()).toBe("web");
    expect(getCompressedSliceSize()).toBe(DEFAULT_SLICE_SIZE);
    expect(getPullCapabilities()).toEqual({
      platform: "web",
      canCreateDocument: false,
      canInsertIntoDocument: true,
      warnsUnknownTrackedChanges: true,
    });
  });

  it("detects iPad (iOS) with 65_536-byte slices and no createDocument", () => {
    setupOfficeMock({ platform: "iOS", wordApi13: true });
    expect(detectWordPlatform()).toBe("ipad");
    expect(getCompressedSliceSize()).toBe(IPAD_SLICE_SIZE);
    expect(IPAD_SLICE_SIZE).toBe(65_536);
    expect(getPullCapabilities()).toEqual({
      platform: "ipad",
      canCreateDocument: false,
      canInsertIntoDocument: true,
      warnsUnknownTrackedChanges: false,
    });
  });

  it("disables insertion on read-only documents", () => {
    setupOfficeMock({ platform: "OfficeOnline", readOnly: true });
    expect(getPullCapabilities().canInsertIntoDocument).toBe(false);
  });
});

describe("readCurrentDocxBytes (chunked getFileAsync push)", () => {
  it("throws a clean error outside Microsoft Word", async () => {
    await expect(readCurrentDocxBytes()).rejects.toThrow(/Microsoft Word/i);
  });

  it("reads multiple slices in order on Desktop with 4_194_304B slices and closes handle", async () => {
    const { getFileAsync, getSliceAsync, closeAsync } = setupOfficeMock({
      platform: "PC",
      slices: [
        [80, 75],
        new Uint8Array([3, 4]),
        "SGk=", // "Hi" -> [72, 105]
      ],
    });

    const bytes = await readCurrentDocxBytes();
    expect(Array.from(bytes)).toEqual([80, 75, 3, 4, 72, 105]);
    expect(getFileAsync).toHaveBeenCalledWith(
      "compressed",
      { sliceSize: 4_194_304 },
      expect.any(Function),
    );
    expect(getSliceAsync).toHaveBeenCalledTimes(3);
    expect(closeAsync).toHaveBeenCalledTimes(1);
  });

  it("uses 65_536-byte slices on iPad and closes handle", async () => {
    const { getFileAsync, closeAsync } = setupOfficeMock({
      platform: "iOS",
      slices: [[1, 2, 3]],
    });

    const bytes = await readCurrentDocxBytes();
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(getFileAsync).toHaveBeenCalledWith(
      "compressed",
      { sliceSize: 65_536 },
      expect.any(Function),
    );
    expect(closeAsync).toHaveBeenCalledTimes(1);
  });

  it("always calls file.closeAsync() in finally even when a slice read fails", async () => {
    const { closeAsync } = setupOfficeMock({
      platform: "PC",
      slices: [[1, 2], new Error("Slice read interrupted")],
    });

    await expect(readCurrentDocxBytes()).rejects.toThrow("Slice read interrupted");
    expect(closeAsync).toHaveBeenCalledTimes(1);
  });

  it("does not mask the original slice error when closeAsync also fails", async () => {
    const { closeAsync } = setupOfficeMock({
      platform: "PC",
      slices: [new Error("Original failure")],
      closeError: "Close also failed",
    });

    await expect(readCurrentDocxBytes()).rejects.toThrow("Original failure");
    expect(closeAsync).toHaveBeenCalledTimes(1);
  });

  it("propagates getFileAsync errors cleanly without calling closeAsync", async () => {
    const { closeAsync } = setupOfficeMock({
      platform: "PC",
      getFileError: "Too many open file handles",
    });

    await expect(readCurrentDocxBytes()).rejects.toThrow("Too many open file handles");
    expect(closeAsync).not.toHaveBeenCalled();
  });
});

describe("pull actions and helpers", () => {
  it("opens docx in a new document on Desktop WordApi 1.3 via createDocument(base64).open()", async () => {
    const { createDocumentSpy, openSpy, syncSpy } = setupOfficeMock({
      platform: "PC",
      wordApi13: true,
    });

    await openDocxInNewDocument("UEsDBA==");
    expect(createDocumentSpy).toHaveBeenCalledWith("UEsDBA==");
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it("refuses openDocxInNewDocument on Word Web or without WordApi 1.3", async () => {
    setupOfficeMock({ platform: "OfficeOnline", wordApi13: true });
    await expect(openDocxInNewDocument("UEsDBA==")).rejects.toThrow(/Desktop Word/i);

    setupOfficeMock({ platform: "Mac", wordApi13: false });
    await expect(openDocxInNewDocument("UEsDBA==")).rejects.toThrow(/WordApi 1\.3|newer version/i);
  });

  it("inserts docx into current document via insertFileFromBase64", async () => {
    const { insertFileFromBase64Spy, syncSpy } = setupOfficeMock({
      platform: "OfficeOnline",
    });

    await insertDocxIntoCurrentDocument("UEsDBA==", "replace");
    expect(insertFileFromBase64Spy).toHaveBeenCalledWith("UEsDBA==", "Replace");
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });

  it("refuses insertDocxIntoCurrentDocument when document is read-only", async () => {
    setupOfficeMock({ platform: "OfficeOnline", readOnly: true });
    await expect(insertDocxIntoCurrentDocument("UEsDBA==")).rejects.toThrow(/read-only/i);
  });

  it("triggers browser download only for HTTPS URLs", () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    triggerBrowserDownload("https://storage.googleapis.com/bucket/NDA.docx", "NDA.docx");
    expect(clickSpy).toHaveBeenCalledTimes(1);

    expect(() => triggerBrowserDownload("javascript:alert(1)", "NDA.docx")).toThrow(/https/i);
  });

  it("encodes large byte arrays to base64 without call stack overflow", () => {
    const large = new Uint8Array(100_000);
    for (let i = 0; i < large.length; i++) large[i] = i % 256;
    const encoded = bytesToBase64(large);
    expect(encoded.length).toBeGreaterThan(100_000);
    expect(atob(encoded).length).toBe(100_000);
  });

  it("derives a safe .docx filename from Office.context.document.url", () => {
    setupOfficeMock({ documentUrl: "https://contoso.sharepoint.com/docs/Master%20NDA.docx?web=1" });
    expect(getCurrentDocumentName()).toBe("Master NDA.docx");

    setupOfficeMock({ documentUrl: "C:\\Users\\lawyer\\Agreement" });
    expect(getCurrentDocumentName()).toBe("Agreement.docx");

    setupOfficeMock({ documentUrl: "" });
    expect(getCurrentDocumentName()).toBe("Document.docx");
  });
});
