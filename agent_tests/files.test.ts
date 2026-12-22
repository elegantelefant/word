// ABOUTME: Unit tests for src/api/files.ts (Elefant Files, versions, diff, presign, confirm, and briefcases).
// ABOUTME: Pins exact /api/v4/api/v1 allowlisted routes, direct GCS transfer without auth leakage, and error handling.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  DOCX_MIME_TYPE,
  EML_MIME_TYPE,
  PDF_MIME_TYPE,
  confirmFileUpload,
  createBriefcase,
  downloadBytesFromSignedUrl,
  downloadFileAsBase64,
  getFile,
  getFileDiff,
  getFileDownloadUrl,
  getFilePreview,
  inferAttachmentContentType,
  isNoTextLayerError,
  listBriefcases,
  listFileVersions,
  listFiles,
  presignFileUpload,
  reviewUploadedFile,
  uploadBytesToSignedUrl,
  uploadDocxFile,
  uploadFileBytes,
} from "@/api/files";
import { ApiError } from "@/api/client";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("files API", () => {
  it("lists user files via GET /files", async () => {
    const files = [
      { id: "01JFILE1", filename: "NDA.docx", status: "ready", version: 2, sizeBytes: 12000 },
    ];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ files })),
    );

    const result = await listFiles("tok-1");
    expect(result).toEqual(files);
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/v4\/api\/v1\/files$/),
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer tok-1" }),
      }),
    );
  });

  it("fetches single file metadata via GET /files/{id}", async () => {
    const file = { id: "01JFILE1", filename: "NDA.docx", status: "ready", version: 1 };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(file)),
    );

    const result = await getFile("01JFILE1", "tok-1");
    expect(result).toEqual(file);
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/api\/v4\/api\/v1\/files\/01JFILE1$/);
  });

  it("lists versions via GET /files/{id}/versions preserving diverged flag", async () => {
    const versions = [
      { id: "01JVER2", filename: "NDA.docx", status: "ready", version: 2, diverged: true },
      { id: "01JVER1", filename: "NDA.docx", status: "ready", version: 1, diverged: false },
    ];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ files: versions })),
    );

    const result = await listFileVersions("01JVER2", "tok-1");
    expect(result).toEqual(versions);
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/api\/v4\/api\/v1\/files\/01JVER2\/versions$/);
  });

  it("fetches structural version diff via GET /files/{id}/diff?against={otherId}", async () => {
    const diff = {
      earlierId: "01JVER1",
      earlierVersion: 1,
      laterId: "01JVER2",
      laterVersion: 2,
      changes: [
        {
          earlierPassage: "30 days",
          laterPassage: "14 days",
          anchorStart: 120,
          anchorEnd: 127,
        },
      ],
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(diff)),
    );

    const result = await getFileDiff("01JVER2", "01JVER1", "tok-1");
    expect(result).toEqual(diff);
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(
      /\/api\/v4\/api\/v1\/files\/01JVER2\/diff\?against=01JVER1$/,
    );
  });

  it("fetches presigned download URL and preview text", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "01JFILE1", downloadUrl: "https://storage.googleapis.com/bucket/doc" })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "01JFILE1", filename: "NDA.docx", text: "Clause 1..." })),
      );

    const dl = await getFileDownloadUrl("01JFILE1", "tok-1");
    expect(dl.downloadUrl).toBe("https://storage.googleapis.com/bucket/doc");
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/api\/v4\/api\/v1\/files\/01JFILE1\/download$/);

    const preview = await getFilePreview("01JFILE1", "tok-1");
    expect(preview.text).toBe("Clause 1...");
    expect(fetchSpy.mock.calls[1]?.[0]).toMatch(/\/api\/v4\/api\/v1\/files\/01JFILE1\/preview$/);
  });

  it("lists and creates briefcases via /briefcases", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ briefcases: [{ id: "bc-1", name: "Acme Merger", kind: "matter" }] })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "bc-2", name: "Beta SPA", kind: "matter" })),
      );

    const list = await listBriefcases("tok-1");
    expect(list).toEqual([{ id: "bc-1", name: "Acme Merger", kind: "matter" }]);
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/api\/v4\/api\/v1\/briefcases$/);

    const created = await createBriefcase("Beta SPA", "tok-1", { kind: "matter" });
    expect(created).toEqual({ id: "bc-2", name: "Beta SPA", kind: "matter" });
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ name: "Beta SPA", kind: "matter" }),
    });
  });

  it("presigns and confirms file upload with optional briefcaseId and versionOf", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          fileId: "01JNEW",
          uploadUrl: "https://storage.googleapis.com/bucket/upload",
          storagePath: "org/u/01JNEW",
        })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));

    const presigned = await presignFileUpload(
      {
        filename: "SPA.docx",
        contentType: DOCX_MIME_TYPE,
        briefcaseId: "bc-1",
        versionOf: "01JOLD",
      },
      "tok-1",
    );
    expect(presigned.fileId).toBe("01JNEW");
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/api\/v4\/api\/v1\/files\/presign$/);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      filename: "SPA.docx",
      contentType: DOCX_MIME_TYPE,
      briefcaseId: "bc-1",
      versionOf: "01JOLD",
    });

    await confirmFileUpload("01JNEW", "tok-1", { briefcaseId: "bc-1" });
    expect(fetchSpy.mock.calls[1]?.[0]).toMatch(/\/api\/v4\/api\/v1\/files$/);
    expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body))).toEqual({
      fileId: "01JNEW",
      briefcaseId: "bc-1",
    });
  });

  it("uploads docx end-to-end (presign -> direct GCS PUT without Bearer token -> confirm)", async () => {
    const bytes = new Uint8Array([80, 75, 3, 4]); // PK\x03\x04
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          fileId: "01JUP",
          uploadUrl: "https://storage.googleapis.com/bucket/signed-put?sig=abc",
        })),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));

    const result = await uploadDocxFile(
      { filename: "Contract.docx", bytes, briefcaseId: "bc-1" },
      "tok-secret",
    );

    expect(result).toEqual({ fileId: "01JUP" });
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    // Second call is the direct GCS PUT — must NOT leak the Elefant Authorization header!
    const [gcsUrl, gcsInit] = fetchSpy.mock.calls[1]!;
    expect(gcsUrl).toBe("https://storage.googleapis.com/bucket/signed-put?sig=abc");
    expect(gcsInit?.method).toBe("PUT");
    const gcsHeaders = (gcsInit?.headers ?? {}) as Record<string, string>;
    expect(gcsHeaders["Content-Type"]).toBe(DOCX_MIME_TYPE);
    expect(gcsHeaders.Authorization).toBeUndefined();
    expect(gcsHeaders.authorization).toBeUndefined();
  });

  it("rejects non-HTTPS signed upload/download URLs", async () => {
    await expect(
      uploadBytesToSignedUrl("http://insecure.example/put", new Uint8Array([1]), DOCX_MIME_TYPE),
    ).rejects.toThrow(/https/i);

    await expect(
      downloadBytesFromSignedUrl("javascript:alert(1)"),
    ).rejects.toThrow(/https/i);
  });

  it("throws a clear error when direct GCS PUT fails and skips confirm", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          fileId: "01JUP",
          uploadUrl: "https://storage.googleapis.com/bucket/signed-put",
        })),
      )
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

    await expect(
      uploadDocxFile({ filename: "Contract.docx", bytes: new Uint8Array([1, 2]) }, "tok-1"),
    ).rejects.toThrow(/upload/i);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("downloads file bytes from presigned GCS URL and encodes base64 without Bearer token", async () => {
    const payload = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          id: "01JDL",
          downloadUrl: "https://storage.googleapis.com/bucket/signed-get?sig=xyz",
        })),
      )
      .mockResolvedValueOnce(new Response(payload, { status: 200 }));

    const result = await downloadFileAsBase64("01JDL", "tok-secret");
    expect(result.downloadUrl).toBe("https://storage.googleapis.com/bucket/signed-get?sig=xyz");
    expect(result.base64).toBe("SGVsbG8=");
    expect(Array.from(result.bytes)).toEqual([72, 101, 108, 108, 111]);

    const [gcsUrl, gcsInit] = fetchSpy.mock.calls[1]!;
    expect(gcsUrl).toBe("https://storage.googleapis.com/bucket/signed-get?sig=xyz");
    expect((gcsInit?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined();
  });

  it("infers MIME types for .docx, .pdf, .eml, and fallback files", () => {
    expect(inferAttachmentContentType("Agreement.DOCX")).toBe(DOCX_MIME_TYPE);
    expect(inferAttachmentContentType("Brief.pdf")).toBe(PDF_MIME_TYPE);
    expect(inferAttachmentContentType("Thread.eml")).toBe(EML_MIME_TYPE);
    expect(inferAttachmentContentType("notes.txt", "text/plain")).toBe("text/plain");
    expect(inferAttachmentContentType("blob.bin")).toBe("application/octet-stream");
  });

  it("uploads .eml and .pdf files via uploadFileBytes with briefcaseId and without leaking Bearer to GCS", async () => {
    const emlBytes = new TextEncoder().encode("Subject: NDA\r\n\r\nPlease sign.");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ fileId: "01JEML", uploadUrl: "https://storage.googleapis.com/b/eml" })),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));

    const res = await uploadFileBytes(
      { filename: "NDA.eml", bytes: emlBytes, contentType: EML_MIME_TYPE, briefcaseId: "bc-9" },
      "tok-secret",
    );
    expect(res).toEqual({ fileId: "01JEML" });
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      filename: "NDA.eml",
      contentType: EML_MIME_TYPE,
      briefcaseId: "bc-9",
    });
    const gcsHeaders = (fetchSpy.mock.calls[1]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(gcsHeaders["Content-Type"]).toBe(EML_MIME_TYPE);
    expect(gcsHeaders.Authorization).toBeUndefined();
    expect(JSON.parse(String(fetchSpy.mock.calls[2]?.[1]?.body))).toEqual({
      fileId: "01JEML",
      briefcaseId: "bc-9",
    });
  });

  it("classifies 422 no_text_layer errors accurately", () => {
    expect(isNoTextLayerError(new ApiError(422, "Scan has no text", "no_text_layer"))).toBe(true);
    expect(isNoTextLayerError(new ApiError(422, "PDF has no_text_layer"))).toBe(true);
    expect(isNoTextLayerError(new ApiError(422, "Other validation error", "invalid_file"))).toBe(false);
    expect(isNoTextLayerError(new Error("no_text_layer"))).toBe(false);
  });

  it("reviews an uploaded file via POST /review with fileIds", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobId: "rev-1", pollUrl: "/jobs/rev-1", status: "queued" })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "rev-1", type: "review", status: "completed", createdAt: "2026-12-22" })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "rev-1",
            status: "completed",
            result: {
              jobType: "review",
              summary: "Indemnity cap is uncapped.",
              issues: [{ category: "liability", severity: "high", description: "No cap on indemnity." }],
            },
          }),
        ),
      );

    const review = await reviewUploadedFile("01JPDF", "tok-1");
    expect(review.summary).toBe("Indemnity cap is uncapped.");
    expect(review.issues).toHaveLength(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toMatch(/\/api\/v4\/api\/v1\/review$/);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({ fileIds: ["01JPDF"] });
  });
});
