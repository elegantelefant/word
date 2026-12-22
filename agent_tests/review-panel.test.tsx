// ABOUTME: Tests for ReviewPanel component — the core user-facing review flow.
// ABOUTME: Covers rendering, scope toggle, review execution, results display, error states.

import { webcrypto, createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ReviewPanel, ReviewResults } from "@/components/panels/ReviewPanel";
import { SettingsContext, type SettingsContextValue } from "@/store/settings";
import { AuthContext, type AuthContextValue } from "@/store/auth";
import { AUTH_INITIAL } from "@/store/auth";
import { UIContext } from "@/store/ui";

// Mock modules
vi.mock("@/api/review", () => ({
  reviewFree: vi.fn(),
  reviewPaid: vi.fn(),
  listPlaybooks: vi.fn(async () => []),
}));

vi.mock("@/lib/office", () => ({
  isOfficeReady: vi.fn(() => false),
  getSelectedText: vi.fn(),
  getDocumentBody: vi.fn(),
  insertText: vi.fn(),
  selectText: vi.fn(),
  addReviewComment: vi.fn(),
  applyReviewChange: vi.fn(),
}));

vi.mock("@/lib/history", () => ({
  addToLocalHistory: vi.fn(),
}));

const noop = () => {};
const noopAsync = async () => {};

function renderPanel(
  settingsOverrides: Partial<SettingsContextValue> = {},
  authOverrides: Partial<AuthContextValue> = {},
) {
  const settings: SettingsContextValue = {
    settings: { apiKey: "AIza-test", model: "gemini-2.5-flash" },
    updateSettings: vi.fn(),
    ...settingsOverrides,
  };

  const auth: AuthContextValue = {
    ...AUTH_INITIAL,
    login: noopAsync,
    logout: noop,
    ...authOverrides,
  };

  return render(
    <SettingsContext value={settings}>
      <AuthContext value={auth}>
        <UIContext value={{ openSettings: vi.fn() }}>
          <ReviewPanel />
        </UIContext>
      </AuthContext>
    </SettingsContext>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  // These flows start with an acknowledged key; google-notice.test.tsx covers first use.
  vi.stubGlobal("crypto", webcrypto);
  localStorage.setItem(`elefant_google_notice_ack_${createHash("sha256").update("AIza-test").digest("hex")}`, "1");
});

afterEach(() => vi.unstubAllGlobals());

describe("ReviewPanel — rendering", () => {
  it("renders scope selector, instructions, and review button", () => {
    renderPanel();

    expect(screen.getByText("Selection")).toBeInTheDocument();
    expect(screen.getByText("Full Document")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/review instructions/i)).toBeInTheDocument();
    expect(screen.getByText("Review Document")).toBeInTheDocument();
  });

  it("names the instructions field with its placeholder's words", () => {
    renderPanel();
    expect(screen.getByRole("textbox", { name: "Review instructions (optional)" })).toBeInTheDocument();
  });

  it("disables review button when no API key (free tier)", () => {
    renderPanel({ settings: { apiKey: "", model: "gemini-2.5-flash" } });

    expect(screen.getByText("Review Document")).toBeDisabled();
    expect(screen.getByText(/gemini api key/i)).toBeInTheDocument();
  });

  it("disables review button when no token (paid tier)", () => {
    renderPanel({}, { tier: "paid", token: null });

    expect(screen.getByText("Review Document")).toBeDisabled();
    expect(screen.getByText(/sign in.*to review/i)).toBeInTheDocument();
  });

  it("enables review button when API key is set (free tier)", () => {
    renderPanel();
    expect(screen.getByText("Review Document")).not.toBeDisabled();
  });

  it("enables review button when token is set (paid tier)", () => {
    renderPanel({}, { tier: "paid", token: "tok-123" });
    expect(screen.getByText("Review Document")).not.toBeDisabled();
  });
});

describe("ReviewPanel — scope toggle", () => {
  it("defaults to selection scope", () => {
    renderPanel();
    const btn = screen.getByText("Selection");
    expect(btn.className).toContain("bg-accent/15");
  });

  it("switches to full document scope", () => {
    renderPanel();
    fireEvent.click(screen.getByText("Full Document"));
    expect(screen.getByText("Full Document").className).toContain("bg-accent/15");
    expect(screen.getByText("Selection").className).not.toContain("bg-accent/15");
  });
});

describe("ReviewPanel — free-tier review", () => {
  it("shows error when text too short (Office not ready)", async () => {
    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(screen.getByText(/requires Microsoft Word/)).toBeInTheDocument();
    });
  });

  it("shows a document-specific message for an empty document in Full Document mode", async () => {
    const { isOfficeReady, getDocumentBody } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getDocumentBody).mockResolvedValue("");

    renderPanel();
    fireEvent.click(screen.getByText("Full Document"));
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(screen.getByText("This document doesn't have enough text to review (at least 10 characters).")).toBeInTheDocument();
    });
    expect(screen.queryByText(/Please select some text/)).not.toBeInTheDocument();
  });

  it("calls reviewFree and displays results", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("This is a legal contract clause that should be reviewed.");

    const { reviewFree } = await import("@/api/review");
    vi.mocked(reviewFree).mockResolvedValue({
      summary: "Generally well-drafted contract.",
      issues: [
        { message: "Ambiguous termination clause", kind: "ambiguity", location: "Section 3.1", suggestion: "Add 30-day notice period" },
        { message: "Missing force majeure", kind: "missing" },
      ],
    });

    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));

    // Should show loading state
    expect(screen.getByText("Reviewing...")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Generally well-drafted contract.")).toBeInTheDocument();
    });

    // Check issues rendered
    expect(screen.getByText("Ambiguous termination clause")).toBeInTheDocument();
    expect(screen.getByText("ambiguity")).toBeInTheDocument();
    expect(screen.getByText("Missing force majeure")).toBeInTheDocument();
    expect(screen.getByText("missing")).toBeInTheDocument();

    // Check location and suggestion
    expect(screen.getByText("Section 3.1")).toBeInTheDocument();
    expect(screen.getByText("Add 30-day notice period")).toBeInTheDocument();
    expect(screen.getByText("Insert")).toBeInTheDocument();

    // Check issues count header
    expect(screen.getByText("Issues (2)")).toBeInTheDocument();
  });

  it("saves to local history on free-tier review", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Sufficient text for review");

    const { reviewFree } = await import("@/api/review");
    vi.mocked(reviewFree).mockResolvedValue({ summary: "Looks good.", issues: [] });

    const { addToLocalHistory } = await import("@/lib/history");

    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(screen.getByText("Looks good.")).toBeInTheDocument();
    });

    expect(addToLocalHistory).toHaveBeenCalledWith({ type: "review", summary: "Looks good." });
  });

  it("uses full document text when document scope selected", async () => {
    const { isOfficeReady, getDocumentBody } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getDocumentBody).mockResolvedValue("Full document body text here");

    const { reviewFree } = await import("@/api/review");
    vi.mocked(reviewFree).mockResolvedValue({ summary: "ok", issues: [] });

    renderPanel();
    fireEvent.click(screen.getByText("Full Document"));
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(vi.mocked(reviewFree).mock.lastCall?.slice(0, 4)).toEqual(["Full document body text here", "AIza-test", "gemini-2.5-flash", undefined]);
    });
  });
});

describe("ReviewPanel — a slow or busy Gemini (#111, #115)", () => {
  async function selectText() {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("The Supplier shall deliver the Goods.");
    return (await import("@/api/review")).reviewFree;
  }

  it("offers Cancel while a free review runs, which stops it and shows no error", async () => {
    const reviewFree = await selectText();
    vi.mocked(reviewFree).mockImplementation((_text, _key, _model, _instructions, signal) =>
      new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")))));

    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Review Document" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByText("Cancelled")).toBeNull();
  });

  it("says calmly which model answered when the chosen one was busy", async () => {
    const reviewFree = await selectText();
    vi.mocked(reviewFree).mockResolvedValue({ summary: "Delivery is unconditional.", issues: [], answeredBy: "gemini-3.8-flash" });

    renderPanel({ settings: { apiKey: "AIza-test", model: "gemini-4-hydrogen" } });
    fireEvent.click(screen.getByText("Review Document"));

    expect(await screen.findByText("Gemini 4 Hydrogen was busy, so Gemini 3.8 Flash answered.")).toBeInTheDocument();
  });

  it("names no model when the chosen one answered", async () => {
    const reviewFree = await selectText();
    vi.mocked(reviewFree).mockResolvedValue({ summary: "Delivery is unconditional.", issues: [], answeredBy: "gemini-4-hydrogen" });

    renderPanel({ settings: { apiKey: "AIza-test", model: "gemini-4-hydrogen" } });
    fireEvent.click(screen.getByText("Review Document"));

    await screen.findByText("Delivery is unconditional.");
    expect(screen.queryByText(/was busy/)).toBeNull();
  });
});

describe("ReviewPanel — paid-tier review", () => {
  const paidResult = {
    summary: "Paid findings",
    issues: [{ title: "Uncapped liability", description: "Exposure is unlimited", targetQuote: "without limit", replacement: "up to fees paid", recommendation: "amend" }],
    clauseDeviations: [{ clauseName: "Notice period", documentLanguage: "Immediate termination", severity: "high", recommendation: "amend", rationale: "Shorter than saved position", suggestedText: "Give 30 days notice", savedPosition: "30 days", savedClauseName: "Standard notice", savedClauseId: "saved-1", sourceFilename: "agreement.docx" }],
  };

  it("renders paid findings and connects quote selection and replacement insertion to Word", async () => {
    const { isOfficeReady, getSelectedText, selectText, insertText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text for paid review");
    vi.mocked(selectText).mockResolvedValue(true);
    const { reviewPaid } = await import("@/api/review");
    vi.mocked(reviewPaid).mockResolvedValue(paidResult);
    renderPanel({}, { tier: "paid", token: "tok-123" });
    fireEvent.click(screen.getByText("Review Document"));
    expect(await screen.findByText("Uncapped liability")).toBeInTheDocument();
    expect(screen.getByText("Exposure is unlimited")).toBeInTheDocument();
    expect(screen.getByText(/without limit/)).toBeInTheDocument();
    expect(screen.getByText("up to fees paid")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Show in document" })[0]!);
    await waitFor(() => expect(selectText).toHaveBeenCalledWith("without limit"));
    fireEvent.click(screen.getAllByRole("button", { name: "Insert" })[0]!);
    await waitFor(() => expect(insertText).toHaveBeenCalledWith("up to fees paid"));
    for (const text of ["Clause deviations (1)", "Notice period", "Immediate termination", "high", "Shorter than saved position", "Give 30 days notice", "30 days", "Standard notice", "agreement.docx"]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    fireEvent.click(screen.getAllByRole("button", { name: "Insert" })[1]!);
    await waitFor(() => expect(insertText).toHaveBeenCalledWith("Give 30 days notice"));
  });

  it("shows paid text without document actions when no callbacks are supplied", () => {
    render(<ReviewResults result={paidResult} />);
    expect(screen.getByText("up to fees paid")).toBeInTheDocument();
    expect(screen.getByText("Notice period")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show in document" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add comment" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply with Track Changes" })).not.toBeInTheDocument();
  });

  it.each([false, new Error("Word selection failed")])("reports a quote that cannot be selected (%s)", async (outcome) => {
    const { isOfficeReady, getSelectedText, selectText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text for paid review");
    if (outcome instanceof Error) vi.mocked(selectText).mockRejectedValue(outcome);
    else vi.mocked(selectText).mockResolvedValue(outcome);
    const { reviewPaid } = await import("@/api/review");
    vi.mocked(reviewPaid).mockResolvedValue(paidResult);
    renderPanel({}, { tier: "paid", token: "tok-123" });
    fireEvent.click(screen.getByText("Review Document"));
    fireEvent.click((await screen.findAllByRole("button", { name: "Show in document" }))[0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent(outcome instanceof Error ? outcome.message : "This text could not be found in the document.");
  });

  it("calls reviewPaid when authenticated", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text for paid review");

    const { reviewPaid } = await import("@/api/review");
    vi.mocked(reviewPaid).mockResolvedValue({ summary: "Reviewed via API.", issues: [] });

    renderPanel({}, { tier: "paid", token: "tok-123" });
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(reviewPaid).toHaveBeenCalledWith(
        "Contract text for paid review",
        "tok-123",
        undefined,
        undefined,
        expect.objectContaining({ signal: expect.any(AbortSignal), onProgress: expect.any(Function) }),
      );
    });
  });

  it("loads playbooks and passes selected playbook_id and perspective to reviewPaid", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text with playbook review");

    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValueOnce([
      { id: "pb-msa", name: "Standard MSA Playbook" },
      { id: "pb-nda", name: "Mutual NDA Playbook" },
    ]);
    vi.mocked(reviewPaid).mockResolvedValue({ summary: "Playbook reviewed.", issues: [] });

    renderPanel({}, { tier: "paid", token: "tok-123" });

    const playbookSelect = await screen.findByRole("combobox", { name: "Playbook" });
    fireEvent.change(playbookSelect, { target: { value: "pb-msa" } });

    const perspectiveSelect = screen.getByRole("combobox", { name: "Perspective" });
    fireEvent.change(perspectiveSelect, { target: { value: "__neutral__" } });

    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));

    await waitFor(() => {
      expect(reviewPaid).toHaveBeenCalledWith(
        "Contract text with playbook review",
        "tok-123",
        undefined,
        { playbook_id: "pb-msa" },
        expect.objectContaining({ perspective: "__neutral__", signal: expect.any(AbortSignal), onProgress: expect.any(Function) }),
      );
    });
  });

  it("supports custom perspective input and degrades gracefully when /playbooks is empty", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text for custom party review");

    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValueOnce([]);
    vi.mocked(reviewPaid).mockResolvedValue({ summary: "Custom perspective done.", issues: [] });

    renderPanel({}, { tier: "paid", token: "tok-123" });

    await waitFor(() => expect(listPlaybooks).toHaveBeenCalledWith("tok-123", expect.any(AbortSignal)));
    expect(screen.queryByRole("combobox", { name: "Playbook" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Perspective" }), { target: { value: "__custom__" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Custom perspective" }), { target: { value: "Acme Licensee" } });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));

    await waitFor(() => {
      expect(reviewPaid).toHaveBeenCalledWith(
        "Contract text for custom party review",
        "tok-123",
        undefined,
        undefined,
        expect.objectContaining({ perspective: "Acme Licensee" }),
      );
    });
  });

  it("shows Cancel button and elapsed progress during paid review, and preserves prior result on cancel or validation error", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("First contract clause for paid review.");

    const { reviewPaid } = await import("@/api/review");
    vi.mocked(reviewPaid).mockResolvedValueOnce({ summary: "Prior review summary.", issues: [] });

    renderPanel({}, { tier: "paid", token: "tok-123" });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    expect(await screen.findByText("Prior review summary.")).toBeInTheDocument();

    // Subsequent validation error (too short) preserves prior result
    vi.mocked(getSelectedText).mockResolvedValueOnce("short");
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 10 characters/);
    expect(screen.getByText("Prior review summary.")).toBeInTheDocument();

    // Subsequent long paid review shows elapsed progress + Cancel, and cancelling preserves prior result
    vi.mocked(getSelectedText).mockResolvedValueOnce("Longer contract clause for second paid review.");
    vi.mocked(reviewPaid).mockImplementationOnce((_text, _token, _instructions, _context, options) => {
      options?.onProgress?.(125_000);
      return new Promise((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    expect(await screen.findByText("Elapsed: 2m 05s")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Review Document" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByText("Prior review summary.")).toBeInTheDocument();
  });

  it("shows Inserted ✓ feedback after Insert / Apply and jumps via clauseReference when targetQuote is absent", async () => {
    const { isOfficeReady, getSelectedText, insertText, selectText, applyReviewChange } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text with indemnity and notice clauses.");
    vi.mocked(insertText).mockResolvedValue(undefined);
    vi.mocked(selectText).mockResolvedValue(true);
    vi.mocked(applyReviewChange).mockResolvedValue(true);

    const { reviewPaid } = await import("@/api/review");
    vi.mocked(reviewPaid).mockResolvedValue({
      summary: "Negotiation summary",
      issues: [
        { title: "Indemnity", description: "Broad indemnity", targetQuote: "all losses", replacement: "direct losses" },
        { title: "Notice", description: "Missing cure period", clauseReference: "Section 9.4", replacement: "15 business days to cure" },
      ],
    });

    renderPanel({}, { tier: "paid", token: "tok-123" });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    await screen.findByText("Negotiation summary");

    // AI disclaimer renders under review results
    expect(screen.getByText(/generated by AI and can be wrong/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Report a problem/ })).toBeInTheDocument();

    // Clicking clauseReference when targetQuote is absent jumps via selectText
    fireEvent.click(screen.getByRole("button", { name: '"Section 9.4"' }));
    await waitFor(() => expect(selectText).toHaveBeenCalledWith("Section 9.4"));

    // Clicking Insert shows Inserted ✓ confirmation on that card
    fireEvent.click(screen.getAllByRole("button", { name: "Insert" })[1]!);
    expect(await screen.findByText("Inserted ✓")).toBeInTheDocument();

    // Clicking Apply with Track Changes also shows Inserted ✓ on the first card
    fireEvent.click(screen.getByRole("button", { name: "Apply with Track Changes" }));
    await waitFor(() => expect(screen.getAllByText("Inserted ✓")).toHaveLength(2));
  });
});

describe("ReviewPanel — error handling", () => {
  it("displays review errors", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Enough text for a review attempt");

    const { reviewFree } = await import("@/api/review");
    vi.mocked(reviewFree).mockRejectedValue(new Error("API key invalid"));

    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(screen.getByText("API key invalid")).toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("API key invalid");

    // Button should be re-enabled after error
    expect(screen.getByText("Review Document")).not.toBeDisabled();
  });
});

describe("ReviewPanel — issue cards", () => {
  it("renders issue without location or suggestion", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Text to review for issues");

    const { reviewFree } = await import("@/api/review");
    vi.mocked(reviewFree).mockResolvedValue({
      summary: "Issues found.",
      issues: [{ message: "Plain issue, no extras", kind: "other" }],
    });

    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(screen.getByText("Plain issue, no extras")).toBeInTheDocument();
    });

    expect(screen.getByText("other")).toBeInTheDocument();
    expect(screen.queryByText("Insert")).not.toBeInTheDocument();
  });

  it("defaults kind to 'other' when missing", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Text for review with unkinded issue");

    const { reviewFree } = await import("@/api/review");
    vi.mocked(reviewFree).mockResolvedValue({
      summary: "Found issue.",
      issues: [{ message: "No kind set" }],
    });

    renderPanel();
    fireEvent.click(screen.getByText("Review Document"));

    await waitFor(() => {
      expect(screen.getByText("No kind set")).toBeInTheDocument();
    });

    expect(screen.getByText("other")).toBeInTheDocument();
  });
});

describe("ReviewPanel — native review actions (#166)", () => {
  async function findings(paid = true) {
    const office = await import("@/lib/office");
    vi.mocked(office.isOfficeReady).mockReturnValue(true);
    vi.mocked(office.getSelectedText).mockResolvedValue("The Supplier has unlimited liability.");
    const api = await import("@/api/review");
    if (paid) vi.mocked(api.reviewPaid).mockResolvedValue({ summary: "Review complete", issues: [
      { description: "Cap liability", targetQuote: "unlimited liability", replacement: "limited liability" },
    ], clauseDeviations: [{ clauseName: "Liability", documentLanguage: "unlimited liability", rationale: "Cap exposure", suggestedText: "limited liability" }] });
    else vi.mocked(api.reviewFree).mockResolvedValue({ summary: "Review complete", issues: [
      { message: "Cap liability", kind: "risk", location: "unlimited liability", suggestion: "limited liability" },
    ] });
    renderPanel({}, paid ? { tier: "paid", token: "token" } : {});
    fireEvent.click(screen.getByText("Review Document"));
    await screen.findByText("Review complete");
    return office;
  }

  it.each([true, false])("wires comments, selection and tracked replacements for paid=%s", async (paid) => {
    const office = await findings(paid);
    vi.mocked(office.selectText).mockResolvedValue(true);
    vi.mocked(office.addReviewComment).mockResolvedValue("added");
    vi.mocked(office.applyReviewChange).mockResolvedValue(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Show in document" })[0]!);
    await waitFor(() => expect(office.selectText).toHaveBeenCalledWith("unlimited liability"));
    fireEvent.click(screen.getAllByRole("button", { name: "Add comment" })[0]!);
    await waitFor(() => expect(office.addReviewComment).toHaveBeenCalledWith("unlimited liability", "Cap liability\n\nlimited liability"));
    expect(await screen.findByRole("status")).toHaveTextContent("Comment added.");
    fireEvent.click(screen.getAllByRole("button", { name: "Apply with Track Changes" })[0]!);
    await waitFor(() => expect(office.applyReviewChange).toHaveBeenCalledWith("unlimited liability", "limited liability"));
    expect(await screen.findByRole("status")).toHaveTextContent("Change applied with Track Changes.");
    if (paid) {
      fireEvent.click(screen.getAllByRole("button", { name: "Add comment" })[1]!);
      await waitFor(() => expect(office.addReviewComment).toHaveBeenCalledWith("unlimited liability", "Liability\n\nCap exposure\n\nlimited liability"));
    }
  });

  it("disables finding writes while an action is pending and clears busy state afterward", async () => {
    const office = await findings();
    let finish!: (value: "added") => void;
    vi.mocked(office.addReviewComment).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getAllByRole("button", { name: "Add comment" })[0]!);
    expect(screen.getAllByRole("button", { name: "Add comment" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getAllByRole("button", { name: "Apply with Track Changes" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getAllByRole("button", { name: "Insert" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByRole("button", { name: "Review Document" })).toBeDisabled();
    finish("added");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Add comment" })[0]).toBeEnabled());
  });

  it("explains the comment selection fallback", async () => {
    const office = await findings();
    vi.mocked(office.addReviewComment).mockResolvedValue("selected");
    fireEvent.click(screen.getAllByRole("button", { name: "Add comment" })[0]!);
    expect(await screen.findByRole("status")).toHaveTextContent("Comments are unavailable in this document. The quoted text is selected; use the finding above.");
  });

  it.each(["comment", "apply"])("reports missing anchors and host failures for %s", async (action) => {
    const office = await findings();
    const helper = action === "comment" ? office.addReviewComment : office.applyReviewChange;
    if (action === "comment") vi.mocked(office.addReviewComment).mockResolvedValue("not-found");
    else vi.mocked(office.applyReviewChange).mockResolvedValue(false);
    const button = screen.getAllByRole("button", { name: action === "comment" ? "Add comment" : "Apply with Track Changes" })[0]!;
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("This text could not be found in the document.");
    vi.mocked(helper).mockRejectedValue(new Error("Document action failed"));
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Document action failed"));
  });

  it("omits quote actions when the finding has no quote or the view has no document callbacks", () => {
    render(<ReviewResults result={{ summary: "Review", issues: [{ description: "Missing clause", suggestion: "Add a clause" }] }} onInsert={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Add comment" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply with Track Changes" })).toBeNull();
  });
});
