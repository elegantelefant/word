// ABOUTME: Tests for ReviewPanel component — the core user-facing review flow.
// ABOUTME: Covers rendering, scope toggle, review execution, results display, error states.

import { webcrypto, createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ReviewPanel, ReviewResults } from "@/components/panels/ReviewPanel";
import { SettingsContext, type SettingsContextValue } from "@/store/settings";
import { AuthContext, type AuthContextValue } from "@/store/auth";
import { AUTH_INITIAL } from "@/store/auth";
import { UIContext } from "@/store/ui";

// Mock modules
vi.mock("@/api/review", () => ({
  listPlaybooks: vi.fn(async () => []),
  reviewFree: vi.fn(),
  reviewPaid: vi.fn(),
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
    expect(await screen.findByRole("button", { name: "Inserted ✓" })).toBeInTheDocument();
    for (const text of ["Clause deviations (1)", "Notice period", "Immediate termination", "high", "Shorter than saved position", "Give 30 days notice", "30 days", "Standard notice", "agreement.docx"]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(insertText).toHaveBeenCalledWith("Give 30 days notice"));
    expect(await screen.findAllByRole("button", { name: "Inserted ✓" })).toHaveLength(2);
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

describe("ReviewPanel — negotiation hygiene (#188)", () => {
  it("loads playbooks and passes context.playbook_id and perspective on paid review", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Agreement text for playbook review.");
    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValue([
      { id: "pb-1", name: "Standard NDA" },
      { id: "pb-2", name: "Enterprise MSA" },
    ]);
    vi.mocked(reviewPaid).mockResolvedValue({ summary: "Checked against playbook.", issues: [] });

    renderPanel({}, { tier: "paid", token: "tok-paid" });

    expect(await screen.findByRole("option", { name: "Enterprise MSA" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Playbook"), { target: { value: "pb-2" } });
    fireEvent.change(screen.getByLabelText("Perspective"), { target: { value: "Buyer" } });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));

    expect(await screen.findByText("Checked against playbook.")).toBeInTheDocument();
    expect(reviewPaid).toHaveBeenCalledWith(
      "Agreement text for playbook review.",
      "tok-paid",
      undefined,
      { playbook_id: "pb-2" },
      expect.objectContaining({ perspective: "Buyer", signal: expect.any(AbortSignal), onProgress: expect.any(Function) }),
    );
  });

  it("supports neutral and custom party perspectives on paid review", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Agreement text for custom perspective.");
    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValue([]);
    vi.mocked(reviewPaid).mockResolvedValue({ summary: "Perspective applied.", issues: [] });

    renderPanel({}, { tier: "paid", token: "tok-paid" });

    fireEvent.change(screen.getByLabelText("Perspective"), { target: { value: "__neutral__" } });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    await waitFor(() => expect(reviewPaid).toHaveBeenCalledWith(
      "Agreement text for custom perspective.",
      "tok-paid",
      undefined,
      undefined,
      expect.objectContaining({ perspective: "__neutral__" }),
    ));

    fireEvent.change(screen.getByLabelText("Perspective"), { target: { value: "__custom__" } });
    fireEvent.change(screen.getByLabelText("Custom perspective"), { target: { value: "  Acme Holdings  " } });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    await waitFor(() => expect(reviewPaid).toHaveBeenLastCalledWith(
      "Agreement text for custom perspective.",
      "tok-paid",
      undefined,
      undefined,
      expect.objectContaining({ perspective: "Acme Holdings" }),
    ));
  });

  it("hides Playbook and Perspective selectors on free tier and degrades silently if playbooks fail", async () => {
    const { listPlaybooks } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockClear();
    vi.mocked(listPlaybooks).mockRejectedValueOnce(new Error("Forbidden"));

    const freeView = renderPanel();
    expect(screen.queryByLabelText("Playbook")).toBeNull();
    expect(screen.queryByLabelText("Perspective")).toBeNull();
    expect(listPlaybooks).not.toHaveBeenCalled();
    freeView.unmount();

    renderPanel({}, { tier: "paid", token: "tok-paid" });
    await waitFor(() => expect(listPlaybooks).toHaveBeenCalledWith("tok-paid", expect.any(AbortSignal)));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Playbook")).toBeInTheDocument();
  });

  it("shows elapsed polling progress while reviewing and clears it after completion", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Long contract text for elapsed progress.");
    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValue([]);

    let emitProgress: ((progress: { attempt: number; elapsedMs: number; status?: "queued" | "running"; message?: string }) => void) | undefined;
    let finish!: (value: { summary: string; issues: [] }) => void;
    vi.mocked(reviewPaid).mockImplementation((_text, _token, _instructions, _context, options) => {
      emitProgress = options?.onProgress;
      return new Promise((resolve) => { finish = resolve; });
    });

    renderPanel({}, { tier: "paid", token: "tok-paid" });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));

    await waitFor(() => expect(emitProgress).toBeTypeOf("function"));
    act(() => emitProgress!({ attempt: 2, elapsedMs: 4_000, status: "queued" }));
    expect(screen.getByRole("status")).toHaveTextContent("Queued (4s)");

    act(() => emitProgress!({ attempt: 35, elapsedMs: 70_000, status: "running", message: "Checking clauses" }));
    expect(screen.getByRole("status")).toHaveTextContent("Checking clauses (1m 10s)");

    await act(async () => finish({ summary: "Completed long review.", issues: [] }));
    expect(await screen.findByText("Completed long review.")).toBeInTheDocument();
    expect(screen.queryByText(/Checking clauses/)).toBeNull();
  });

  it("tracks Inserted ✓ per finding and leaves failed inserts unmarked", async () => {
    const { isOfficeReady, getSelectedText, insertText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract with two findings.");
    vi.mocked(insertText)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Word busy"));
    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValue([]);
    vi.mocked(reviewPaid).mockResolvedValue({
      summary: "Two findings.",
      issues: [
        { description: "Issue one", replacement: "Fix one" },
        { description: "Issue two", replacement: "Fix two" },
      ],
    });

    renderPanel({}, { tier: "paid", token: "tok-paid" });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));

    const buttons = await screen.findAllByRole("button", { name: "Insert" });
    expect(buttons).toHaveLength(2);

    fireEvent.click(buttons[0]!);
    expect(await screen.findByRole("button", { name: "Inserted ✓" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Insert" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Insert" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Word busy");
    expect(screen.getAllByRole("button", { name: "Inserted ✓" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Insert" })).toHaveLength(1);
  });

  it("offers Show in document for clauseReference when targetQuote is absent and falls back when quote misses", async () => {
    const { isOfficeReady, getSelectedText, selectText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract with section references.");
    vi.mocked(selectText).mockImplementation(async (query) => query === "Section 4.2" || query === "Section 7.1");
    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValue([]);
    vi.mocked(reviewPaid).mockResolvedValue({
      summary: "Clause references present.",
      issues: [
        { description: "Only ref", clauseReference: "Section 4.2" },
        { description: "Paraphrased quote", targetQuote: "missing exact quote", clauseReference: "Section 7.1" },
      ],
    });

    renderPanel({}, { tier: "paid", token: "tok-paid" });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));

    const showButtons = await screen.findAllByRole("button", { name: "Show in document" });
    expect(showButtons).toHaveLength(2);
    // Only the finding with targetQuote gets comment action.
    expect(screen.getAllByRole("button", { name: "Add comment" })).toHaveLength(1);

    fireEvent.click(showButtons[0]!);
    await waitFor(() => expect(selectText).toHaveBeenCalledWith("Section 4.2"));
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(showButtons[1]!);
    await waitFor(() => {
      expect(selectText).toHaveBeenCalledWith("missing exact quote");
      expect(selectText).toHaveBeenCalledWith("Section 7.1");
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("preserves prior review results when a later review fails validation or is cancelled", async () => {
    const { isOfficeReady, getSelectedText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Valid contract clause for initial review.");
    const { listPlaybooks, reviewPaid } = await import("@/api/review");
    vi.mocked(listPlaybooks).mockResolvedValue([]);
    vi.mocked(reviewPaid)
      .mockResolvedValueOnce({ summary: "Prior review summary.", issues: [{ description: "Existing finding" }] })
      .mockImplementationOnce((_text, _token, _instructions, _context, options) =>
        new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")))));

    renderPanel({}, { tier: "paid", token: "tok-paid" });
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    expect(await screen.findByText("Prior review summary.")).toBeInTheDocument();

    // Validation failure preserves prior result.
    vi.mocked(getSelectedText).mockResolvedValueOnce("short");
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 10 characters/);
    expect(screen.getByText("Prior review summary.")).toBeInTheDocument();
    expect(screen.getByText("Existing finding")).toBeInTheDocument();

    // Cancelling an in-flight paid review preserves prior result and shows no error.
    vi.mocked(getSelectedText).mockResolvedValueOnce("Another valid contract clause to review.");
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Review Document" })).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Prior review summary.")).toBeInTheDocument();
    expect(screen.getByText("Existing finding")).toBeInTheDocument();
  });
});

describe("review API — playbooks, perspective and progress (#188)", () => {
  it("lists playbooks and sends context.playbook_id, perspective and onProgress in reviewPaid", async () => {
    const api = await vi.importActual<typeof import("@/api/review")>("@/api/review");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/playbooks")) {
        return new Response(JSON.stringify({ playbooks: [{ id: "pb-9", name: "Board NDA" }] }));
      }
      if (url.endsWith("/review") && init?.method === "POST") {
        return new Response(JSON.stringify({ jobId: "job-pb", pollUrl: "/jobs/job-pb", status: "queued" }));
      }
      if (url.endsWith("/jobs/job-pb")) {
        return new Response(JSON.stringify({ id: "job-pb", type: "review", status: "completed", createdAt: "2026-01-01" }));
      }
      if (url.endsWith("/jobs/job-pb/result")) {
        return new Response(JSON.stringify({ id: "job-pb", status: "completed", result: { summary: "Done", issues: [] } }));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const playbooks = await api.listPlaybooks("tok-api");
    expect(playbooks).toEqual([{ id: "pb-9", name: "Board NDA" }]);

    const onProgress = vi.fn();
    const res = await api.reviewPaid("Contract text", "tok-api", "Check cap", { playbook_id: "pb-9" }, { perspective: "Buyer", onProgress });
    expect(res.summary).toBe("Done");

    const postCall = fetchSpy.mock.calls.find(([url]) => String(url).endsWith("/review"))!;
    expect(JSON.parse(postCall[1]!.body as string)).toEqual({
      text: "Contract text",
      instructions: "Check cap",
      context: { playbook_id: "pb-9" },
      perspective: "Buyer",
    });
  });
});
