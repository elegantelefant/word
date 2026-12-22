// ABOUTME: Component tests for FilesPanel — Elefant Files & Briefcase pull/push + version diff.
// ABOUTME: Exercises SendNotice consent, Desktop/Web pull branching, version diffs, and zero-credit-count invariant.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { FilesPanel } from "@/components/panels/FilesPanel";
import { SendNoticeProvider } from "@/components/SendNotice";
import { AuthContext, AUTH_INITIAL, type AuthContextValue } from "@/store/auth";
import { UpsellContext } from "@/store/upsell";
import {
  getCurrentDocumentName,
  getPullCapabilities,
  insertDocxIntoCurrentDocument,
  openDocxInNewDocument,
  readCurrentDocxBytes,
  triggerBrowserDownload,
} from "@/lib/office-file";

vi.mock("@/lib/office-file", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/office-file")>();
  return {
    ...actual,
    getPullCapabilities: vi.fn(),
    getCurrentDocumentName: vi.fn(() => "Lease.docx"),
    readCurrentDocxBytes: vi.fn(async () => new Uint8Array([80, 75, 3, 4])),
    openDocxInNewDocument: vi.fn(async () => {}),
    insertDocxIntoCurrentDocument: vi.fn(async () => {}),
    triggerBrowserDownload: vi.fn(),
  };
});

function renderFiles(options: {
  tier?: "free" | "paid";
  token?: string | null;
  upsell?: boolean;
  withSendNotice?: boolean;
  active?: boolean;
} = {}) {
  const auth: AuthContextValue = {
    ...AUTH_INITIAL,
    tier: options.tier ?? "paid",
    token: options.token === undefined ? "tok-123" : options.token,
    login: async () => {},
    logout: () => {},
  };
  const panel = <FilesPanel active={options.active ?? true} />;
  const content = options.withSendNotice ? <SendNoticeProvider>{panel}</SendNoticeProvider> : panel;
  return render(
    <UpsellContext value={options.upsell ?? true}>
      <AuthContext value={auth}>{content}</AuthContext>
    </UpsellContext>,
  );
}

const SAMPLE_FILES = [
  {
    id: "01JFILE2",
    filename: "SPA.docx",
    status: "ready",
    version: 2,
    sizeBytes: 24576,
    updatedAt: "2026-12-20T10:00:00Z",
    usageCount: 1,
  },
  {
    id: "01JFILE3",
    filename: "Memo.pdf",
    status: "ready",
    version: 1,
    sizeBytes: 10240,
    updatedAt: "2026-12-19T10:00:00Z",
    usageCount: 0,
  },
];

const SAMPLE_BRIEFCASES = [
  { id: "bc-1", name: "Acme Acquisition", kind: "matter" },
  { id: "bc-2", name: "General Research", kind: "research" },
];

function mockFilesAndBriefcases(files = SAMPLE_FILES, briefcases = SAMPLE_BRIEFCASES) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/files")) {
      return new Response(JSON.stringify({ files }));
    }
    if (url.endsWith("/briefcases")) {
      return new Response(JSON.stringify({ briefcases }));
    }
    return new Response("Not Found", { status: 404 });
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getPullCapabilities).mockReturnValue({
    platform: "desktop",
    canCreateDocument: true,
    canInsertIntoDocument: true,
    warnsUnknownTrackedChanges: false,
  });
  vi.mocked(getCurrentDocumentName).mockReturnValue("Lease.docx");
  vi.mocked(readCurrentDocxBytes).mockResolvedValue(new Uint8Array([80, 75, 3, 4]));
  vi.mocked(openDocxInNewDocument).mockResolvedValue();
  vi.mocked(insertDocxIntoCurrentDocument).mockResolvedValue();
  vi.mocked(triggerBrowserDownload).mockImplementation(() => {});
});

describe("FilesPanel — signed out", () => {
  it("shows one quiet Elefant account line without upsell or credit counts", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { container } = renderFiles({ tier: "free", token: null });
    expect(screen.getByText("Elefant Files needs an Elefant account. Sign in from Settings.")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.textContent).not.toMatch(/credit/i);
  });
});

describe("FilesPanel — browse & briefcases", () => {
  it("lists Elefant files and briefcases, and never displays credit counts", async () => {
    mockFilesAndBriefcases();
    const { container } = renderFiles();

    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();
    expect(screen.getByText("Memo.pdf")).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Acme Acquisition" })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/credit/i);
  });

  it("still renders files when briefcases endpoint fails (e.g. narrowed seat)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response("Forbidden", { status: 403 });
      return new Response("Not Found", { status: 404 });
    });

    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "My Files (no briefcase)" })).toBeInTheDocument();
  });

  it("filters files by filename", async () => {
    mockFilesAndBriefcases();
    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter files"), { target: { value: "memo" } });
    expect(screen.queryByText("SPA.docx")).not.toBeInTheDocument();
    expect(screen.getByText("Memo.pdf")).toBeInTheDocument();
  });
});

describe("FilesPanel — push current Word document", () => {
  it("requires SendNotice consent before reading or uploading the current document", async () => {
    mockFilesAndBriefcases();
    renderFiles({ withSendNotice: true });
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save to Elefant" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/Elefant/);
    expect(readCurrentDocxBytes).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(readCurrentDocxBytes).not.toHaveBeenCalled();
  });

  it("pushes current document to chosen briefcase after consent and refreshes list", async () => {
    localStorage.setItem("elefant_send_ack_elefant", "1");
    let uploaded = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/files") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({
          files: uploaded
            ? [{ id: "01JNEW", filename: "Lease.docx", status: "ready", version: 1, sizeBytes: 4 }, ...SAMPLE_FILES]
            : SAMPLE_FILES,
        }));
      }
      if (url.endsWith("/briefcases")) {
        return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      }
      if (url.endsWith("/files/presign")) {
        return new Response(JSON.stringify({
          fileId: "01JNEW",
          uploadUrl: "https://storage.googleapis.com/bucket/put-lease",
        }));
      }
      if (url === "https://storage.googleapis.com/bucket/put-lease") {
        return new Response(null, { status: 200 });
      }
      if (url.endsWith("/files") && init?.method === "POST") {
        uploaded = true;
        return new Response(JSON.stringify({ ok: true }));
      }
      return new Response("Not Found", { status: 404 });
    });

    renderFiles({ withSendNotice: true });
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Briefcase destination"), { target: { value: "bc-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to Elefant" }));

    expect(await screen.findByText("Saved Lease.docx to Acme Acquisition.")).toBeInTheDocument();
    expect(await screen.findByText("Lease.docx")).toBeInTheDocument();

    const presignCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith("/files/presign"));
    expect(JSON.parse(String(presignCall?.[1]?.body))).toMatchObject({
      filename: "Lease.docx",
      briefcaseId: "bc-1",
    });

    const confirmCall = fetchSpy.mock.calls.find(
      ([u, init]) => String(u).endsWith("/files") && init?.method === "POST",
    );
    expect(JSON.parse(String(confirmCall?.[1]?.body))).toEqual({
      fileId: "01JNEW",
      briefcaseId: "bc-1",
    });
  });

  it("shows a clean error when saving outside Word", async () => {
    mockFilesAndBriefcases();
    vi.mocked(readCurrentDocxBytes).mockRejectedValueOnce(
      new Error("Saving the current document requires Microsoft Word: open Elefant from the Word ribbon."),
    );

    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save to Elefant" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Microsoft Word/i);
  });
});

describe("FilesPanel — pull branching (Desktop vs Word Web)", () => {
  it("opens .docx in a new document on Desktop WordApi 1.3", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      if (url.endsWith("/files/01JFILE2/download")) {
        return new Response(JSON.stringify({
          id: "01JFILE2",
          downloadUrl: "https://storage.googleapis.com/bucket/spa",
        }));
      }
      if (url === "https://storage.googleapis.com/bucket/spa") {
        return new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open SPA.docx in Word" }));
    await waitFor(() => expect(openDocxInNewDocument).toHaveBeenCalledWith("UEsDBA=="));
    expect(screen.getByRole("status")).toHaveTextContent("Opened SPA.docx in Word.");
  });

  it("gates Word Web insertFileFromBase64 behind explicit Unknown tracked-changes confirmation", async () => {
    vi.mocked(getPullCapabilities).mockReturnValue({
      platform: "web",
      canCreateDocument: false,
      canInsertIntoDocument: true,
      warnsUnknownTrackedChanges: true,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      if (url.endsWith("/files/01JFILE2/download")) {
        return new Response(JSON.stringify({
          id: "01JFILE2",
          downloadUrl: "https://storage.googleapis.com/bucket/spa",
        }));
      }
      if (url === "https://storage.googleapis.com/bucket/spa") {
        return new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open SPA\.docx in Word/ })).not.toBeInTheDocument();

    // First click opens warning gate — MUST NOT insert yet!
    fireEvent.click(screen.getByRole("button", { name: "Insert SPA.docx into document" }));
    expect(insertDocxIntoCurrentDocument).not.toHaveBeenCalled();
    expect(screen.getByText(/attributes inserted tracked changes to Unknown/i)).toBeInTheDocument();

    // Confirm triggers actual download + insertFileFromBase64
    fireEvent.click(screen.getByRole("button", { name: "Confirm insert" }));
    await waitFor(() => expect(insertDocxIntoCurrentDocument).toHaveBeenCalledWith("UEsDBA=="));
    expect(screen.getByRole("status")).toHaveTextContent("Inserted SPA.docx into the current document.");
  });

  it("downloads file via presigned URL on Word Web / non-docx files", async () => {
    vi.mocked(getPullCapabilities).mockReturnValue({
      platform: "web",
      canCreateDocument: false,
      canInsertIntoDocument: true,
      warnsUnknownTrackedChanges: true,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      if (url.endsWith("/files/01JFILE3/download")) {
        return new Response(JSON.stringify({
          id: "01JFILE3",
          downloadUrl: "https://storage.googleapis.com/bucket/memo.pdf",
        }));
      }
      return new Response("Not Found", { status: 404 });
    });

    renderFiles();
    expect(await screen.findByText("Memo.pdf")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Download Memo.pdf" }));
    await waitFor(() =>
      expect(triggerBrowserDownload).toHaveBeenCalledWith(
        "https://storage.googleapis.com/bucket/memo.pdf",
        "Memo.pdf",
      ),
    );
  });
});

describe("FilesPanel — version history & diff", () => {
  it("loads version history and renders structural diff between two versions", async () => {
    const versions = [
      { id: "01JFILE2", filename: "SPA.docx", status: "ready", version: 2, diverged: true, updatedAt: "2026-12-20T10:00:00Z" },
      { id: "01JFILE1", filename: "SPA.docx", status: "ready", version: 1, diverged: false, updatedAt: "2026-12-18T10:00:00Z" },
    ];
    const diff = {
      earlierId: "01JFILE1",
      earlierVersion: 1,
      laterId: "01JFILE2",
      laterVersion: 2,
      changes: [
        {
          earlierPassage: "Indemnity cap is SGD 500,000.",
          laterPassage: "Indemnity cap is SGD 1,000,000.",
          anchorStart: 42,
          anchorEnd: 73,
        },
      ],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      if (url.endsWith("/files/01JFILE2/versions")) return new Response(JSON.stringify({ files: versions }));
      if (url.includes("/files/01JFILE2/diff?against=01JFILE1")) return new Response(JSON.stringify(diff));
      return new Response("Not Found", { status: 404 });
    });

    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Versions for SPA.docx" }));
    expect(await screen.findByText("v1")).toBeInTheDocument();
    expect(screen.getByText("Diverged")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Compare versions" }));
    expect(await screen.findByText("Changes: v1 to v2")).toBeInTheDocument();
    expect(screen.getByText("Indemnity cap is SGD 500,000.")).toBeInTheDocument();
    expect(screen.getByText("Indemnity cap is SGD 1,000,000.")).toBeInTheDocument();
  });

  it("shows empty-diff message when two versions have no text differences", async () => {
    const versions = [
      { id: "01JFILE2", filename: "SPA.docx", status: "ready", version: 2 },
      { id: "01JFILE1", filename: "SPA.docx", status: "ready", version: 1 },
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      if (url.endsWith("/files/01JFILE2/versions")) return new Response(JSON.stringify({ files: versions }));
      if (url.includes("/files/01JFILE2/diff?against=01JFILE1")) {
        return new Response(JSON.stringify({
          earlierId: "01JFILE1",
          earlierVersion: 1,
          laterId: "01JFILE2",
          laterVersion: 2,
          changes: [],
        }));
      }
      return new Response("Not Found", { status: 404 });
    });

    renderFiles();
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Versions for SPA.docx" }));
    await screen.findByText("v1");
    fireEvent.click(screen.getByRole("button", { name: "Compare versions" }));
    expect(await screen.findByText("No text differences between v1 and v2.")).toBeInTheDocument();
  });

  it("supports pushing as a new version of an existing file and respects plan-limit upsell toggle", async () => {
    localStorage.setItem("elefant_send_ack_elefant", "1");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/files")) return new Response(JSON.stringify({ files: SAMPLE_FILES }));
      if (url.endsWith("/briefcases")) return new Response(JSON.stringify({ briefcases: SAMPLE_BRIEFCASES }));
      if (url.endsWith("/files/presign")) {
        return new Response(JSON.stringify({
          error: true,
          statusCode: 429,
          statusMessage: "backend_error",
          message: "backend_error",
          data: {
            message: "Briefcase save limit reached.",
            detail: { reason: "over_plan_quota" },
          },
        }), { status: 429 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const { unmount } = renderFiles({ withSendNotice: true, upsell: true });
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Version of file"), { target: { value: "01JFILE2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to Elefant" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Briefcase save limit reached.");
    expect(within(alert).getByRole("link", { name: "See plans" })).toHaveAttribute(
      "href",
      "https://elefant.legal/pricing",
    );
    const presignCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith("/files/presign"));
    expect(JSON.parse(String(presignCall?.[1]?.body))).toMatchObject({ versionOf: "01JFILE2" });
    unmount();

    // With upsell off, no plans link is rendered
    renderFiles({ withSendNotice: true, upsell: false });
    expect(await screen.findByText("SPA.docx")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save to Elefant" }));
    const alertNoUpsell = await screen.findByRole("alert");
    expect(alertNoUpsell).toHaveTextContent("Briefcase save limit reached.");
    expect(within(alertNoUpsell).queryByRole("link")).toBeNull();
  });
});
