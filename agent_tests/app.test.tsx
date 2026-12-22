// ABOUTME: Tests for App root component — tab routing, settings overlay, providers.
// ABOUTME: Verifies tab switching, settings toggle, and context provider wiring.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import { App } from "@/App";
import { useAuthProvider } from "@/hooks/useAuth";

vi.mock("@/api/account", () => ({
  getMe: vi.fn(),
}));

vi.mock("@/api/auth", () => ({
  getSavedToken: vi.fn(() => null),
  saveToken: vi.fn(),
  clearToken: vi.fn(),
  openLoginDialog: vi.fn(),
  signInNeedsClick: vi.fn(() => false),
}));

vi.mock("@/lib/office", () => ({
  isOfficeReady: vi.fn(() => false),
  getSelectedText: vi.fn(),
  getDocumentBody: vi.fn(),
  insertText: vi.fn(),
}));

vi.mock("@/lib/polling", () => ({
  pollForResult: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuthProvider: vi.fn(),
}));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  localStorage.clear();

  vi.mocked(useAuthProvider).mockReturnValue({
    token: null,
    user: null,
    tier: "free",
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  });
});

describe("App", () => {
  it("renders with the Analysis tab hidden by default", () => {
    render(<App />);
    expect(screen.getByText("Elefant")).toBeInTheDocument();
    expect(screen.getByRole("main").children).toHaveLength(6);
    expect(screen.getByRole("tab", { name: /Files/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /History/ })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Analysis/ })).not.toBeInTheDocument();
    // Review tab and Review Document button both exist
    expect(screen.getByText("Review Document")).toBeInTheDocument();
  });

  it("renders the Analysis tab when the feature flag is true", () => {
    vi.stubEnv("VITE_FULL_ANALYSIS", "true");
    render(<App />);

    expect(screen.getByRole("tab", { name: /Analysis/ })).toBeInTheDocument();
    expect(screen.getByRole("main").children).toHaveLength(7);
  });

  it("opens the Files tab to a quiet Elefant account message when signed out (#167)", () => {
    render(<App />);
    const filesTab = screen.getByRole("tab", { name: /Files/ });
    expect(filesTab).toHaveAccessibleName("Files, needs an Elefant account");
    fireEvent.click(filesTab);
    expect(filesTab).toHaveClass("border-ring");
    expect(screen.getByText("Elefant Files needs an Elefant account. Sign in from Settings.")).toBeInTheDocument();
  });

  it("opens a paid-only tab for free tier to one quiet line (#97)", () => {
    render(<App />);
    const mammothTab = screen.getByRole("tab", { name: /Mammoth/ });
    fireEvent.click(mammothTab);
    expect(mammothTab).toHaveClass("border-ring");
    expect(screen.getByText(/^Mammoth comes with Elefant.s paid plans\./)).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Analysis/ })).not.toBeInTheDocument();
  });

  it("keeps free tabs enabled", () => {
    render(<App />);
    const nav = screen.getByRole("tablist");
    const historyTab = within(nav).getByRole("tab", { name: /History/ });
    const reviewTab = within(nav).getByRole("tab", { name: /Review/ });
    expect(reviewTab).toBeEnabled();
    expect(historyTab).toBeEnabled();
  });

  it("switches to History tab", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("tab", { name: /History/ }));
    expect(screen.getByText(/review history/i)).toBeInTheDocument();
  });

  it("opens and closes settings panel", () => {
    render(<App />);
    fireEvent.click(screen.getByLabelText("Settings"));
    // Settings panel visible — shows API key section for free tier
    expect(screen.getByPlaceholderText("AIza...")).toBeInTheDocument();
    const studio = screen.getByRole("link", { name: /^Google AI Studio/ });
    expect(within(studio).getByRole("img", { name: "Opens outside Word" })).toBeInTheDocument();

    // Close settings via aria-label button
    fireEvent.click(screen.getByLabelText("Close"));
    // Back to main layout — tab bar visible
    expect(screen.getByText("Clauses")).toBeInTheDocument();
  });

  it("preserves in-progress panel inputs across opening and closing Settings (#189)", () => {
    render(<App />);
    const instructions = screen.getByLabelText("Review instructions (optional)") as HTMLTextAreaElement;
    fireEvent.change(instructions, { target: { value: "Check governing law and indemnity cap." } });

    fireEvent.click(screen.getByLabelText("Settings"));
    expect(screen.getByPlaceholderText("AIza...")).toBeInTheDocument();
    // Main layout stays mounted but hidden/inert while Settings is open.
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Close"));
    expect((screen.getByLabelText("Review instructions (optional)") as HTMLTextAreaElement).value)
      .toBe("Check governing law and indemnity cap.");
  });

  it("supports ArrowRight, ArrowLeft, Home, End keyboard navigation and narrow-pane scroll on tabs (#189)", () => {
    render(<App />);
    const tablist = screen.getByRole("tablist");
    expect(tablist).toHaveClass("overflow-x-auto");

    const reviewTab = within(tablist).getByRole("tab", { name: /^Review$/ });
    const clausesTab = within(tablist).getByRole("tab", { name: /^Clauses$/ });
    const citationsTab = within(tablist).getByRole("tab", { name: /Citations/ });
    const historyTab = within(tablist).getByRole("tab", { name: /^History$/ });

    expect(reviewTab).toHaveClass("whitespace-nowrap");
    expect(citationsTab).toHaveAccessibleName("Citations, needs an Elefant account");

    reviewTab.focus();
    fireEvent.keyDown(reviewTab, { key: "ArrowRight" });
    expect(clausesTab).toHaveAttribute("aria-selected", "true");
    expect(clausesTab).toHaveFocus();

    fireEvent.keyDown(clausesTab, { key: "End" });
    expect(historyTab).toHaveAttribute("aria-selected", "true");
    expect(historyTab).toHaveFocus();

    fireEvent.keyDown(historyTab, { key: "ArrowRight" });
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    expect(reviewTab).toHaveFocus();

    fireEvent.keyDown(reviewTab, { key: "ArrowLeft" });
    expect(historyTab).toHaveAttribute("aria-selected", "true");
    expect(historyTab).toHaveFocus();

    fireEvent.keyDown(historyTab, { key: "Home" });
    expect(reviewTab).toHaveAttribute("aria-selected", "true");
    expect(reviewTab).toHaveFocus();
  });

  it("shows auth.error Retry banner at top of main pane and loading skeleton while auth.loading is true", async () => {
    const login = vi.fn(async () => {});
    const { getSavedToken } = await import("@/api/auth");
    vi.mocked(getSavedToken).mockReturnValue("saved-tok");
    vi.mocked(useAuthProvider).mockReturnValue({
      token: null,
      user: null,
      tier: "free",
      loading: false,
      error: "Couldn't reach Elefant to check your account.",
      login,
      logout: vi.fn(),
    });

    const { unmount } = render(<App />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't reach Elefant to check your account.");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(login).toHaveBeenCalledWith("saved-tok");
    unmount();

    vi.mocked(useAuthProvider).mockReturnValue({
      token: null,
      user: null,
      tier: "free",
      loading: true,
      login,
      logout: vi.fn(),
    });
    render(<App />);
    expect(screen.getByRole("status", { name: "Checking your account" })).toBeInTheDocument();
    expect(screen.getByText("Checking your account...")).toBeInTheDocument();
  });

  it("renders paid review contract fields without inserting a recommendation", async () => {
    vi.mocked(useAuthProvider).mockReturnValue({
      token: "paid-token", user: null, tier: "paid", loading: false,
      login: vi.fn(), logout: vi.fn(),
    });
    const { isOfficeReady, getSelectedText, insertText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text with an unlimited liability clause.");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/playbooks")) return new Response(JSON.stringify({ playbooks: [] }));
      if (path.endsWith("/review")) {
        return new Response(JSON.stringify({
          jobId: "review-job", pollUrl: "/api/v1/jobs/review-job", status: "queued",
        }));
      }
      return new Response("Not Found", { status: 404 });
    });
    const { pollForResult } = await import("@/lib/polling");
    vi.mocked(pollForResult).mockResolvedValueOnce({
      id: "review-job", status: "completed", result: {
        summary: "Review completed.",
        issues: [{
          category: "liability", severity: "high", recommendation: "negotiate",
          clauseReference: "Section 7.2", sourceFilename: "contract.docx",
          description: "Liability is unlimited.", explanation: "The clause has no financial cap.",
        }],
      },
    });

    // Already told where the text goes; the one-time screen has its own tests (send-notice-word).
    localStorage.setItem("elefant_send_ack_elefant", "1");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
    expect(await screen.findByText("Liability is unlimited.")).toBeInTheDocument();
    expect(screen.getByText("liability")).toHaveClass("bg-muted");
    expect(screen.getByText("high")).toBeInTheDocument();
    expect(screen.getByText('"Section 7.2"')).toBeInTheDocument();
    expect(screen.getByText("contract.docx")).toBeInTheDocument();
    expect(screen.getByText("The clause has no financial cap.")).toBeInTheDocument();
    expect(screen.getByText("negotiate")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert", exact: true })).not.toBeInTheDocument();
    expect(insertText).not.toHaveBeenCalled();
    expect(pollForResult).toHaveBeenCalledWith(
      "review-job",
      "paid-token",
      undefined,
      undefined,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it("refetches clauses when returning to the Clauses tab", async () => {
    vi.mocked(useAuthProvider).mockReturnValue({
      token: "tok-123",
      user: null,
      tier: "paid",
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    const database = {
      id: "db1",
      name: "Standard Clauses",
      clauseCount: 1,
    };

    const initialClause = {
      id: "c1",
      name: "Initial Clause",
      content: "Initial text",
    };

    const refreshedClause = {
      id: "c2",
      name: "Refreshed Clause",
      content: "Updated text",
    };

    let clauseFetchCount = 0;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/playbooks")) {
          return new Response(JSON.stringify({ playbooks: [] }));
        }
        if (path.includes("/clause-databases/") && path.endsWith("/clauses")) {
          clauseFetchCount++;
          return new Response(JSON.stringify({ clauses: [clauseFetchCount === 1 ? initialClause : refreshedClause] }));
        }
        if (path.endsWith("/clause-databases")) {
          return new Response(JSON.stringify({ databases: [database] }));
        }
        return new Response("Not Found", { status: 404 });
      });

    render(<App />);
    const navigation = screen.getByRole("tablist");
    fireEvent.click(
      within(navigation).getByRole("tab", { name: /^Clauses$/ }),
    );

    await waitFor(() => {
      expect(screen.getByText("Initial Clause")).toBeInTheDocument();
    });

    fireEvent.click(
      within(navigation).getByRole("tab", { name: /^Review$/ }),
    );

    fireEvent.click(
      within(navigation).getByRole("tab", { name: /^Clauses$/ }),
    );
    await waitFor(() => {
      expect(screen.getByText("Refreshed Clause")).toBeInTheDocument();
    });

    const clauseCalls = fetchSpy.mock.calls.filter(([input]) => String(input).includes("/clause-databases"));
    expect(clauseCalls).toHaveLength(4);
  });
});

describe("App with upsell off (#97, Teams on mobile)", () => {
  it("opens a paid-only tab without any plans mention or pricing link", async () => {
    const { UpsellContext } = await import("@/store/upsell");
    const { container } = render(<UpsellContext value={false}><App /></UpsellContext>);
    fireEvent.click(screen.getByRole("tab", { name: /Mammoth/ }));
    expect(container.querySelector('a[href="https://elefant.legal/pricing"]')).toBeNull();
    expect(container.textContent).not.toMatch(/paid plans/i);
  });
});
