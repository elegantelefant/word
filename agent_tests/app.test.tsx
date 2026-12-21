// ABOUTME: Tests for App root component — tab routing, settings overlay, providers.
// ABOUTME: Verifies tab switching, settings toggle, and context provider wiring.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import { App } from "@/App";
import { useAuthProvider } from "@/hooks/useAuth";
import type { MeResponse } from "@/types/api";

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
    expect(screen.getByRole("main").children).toHaveLength(5);
    expect(screen.getByRole("tab", { name: /History/ })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Analysis/ })).not.toBeInTheDocument();
    // Review tab and Review Document button both exist
    expect(screen.getByText("Review Document")).toBeInTheDocument();
  });

  it("renders the Analysis tab when the feature flag is true", () => {
    vi.stubEnv("VITE_FULL_ANALYSIS", "true");
    render(<App />);

    expect(screen.getByRole("tab", { name: /Analysis/ })).toBeInTheDocument();
    expect(screen.getByRole("main").children).toHaveLength(6);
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

  it("renders paid review contract fields without inserting a recommendation", async () => {
    vi.mocked(useAuthProvider).mockReturnValue({
      token: "paid-token", user: null, tier: "paid", loading: false,
      login: vi.fn(), logout: vi.fn(),
    });
    const { isOfficeReady, getSelectedText, insertText } = await import("@/lib/office");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("Contract text with an unlimited liability clause.");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({
      jobId: "review-job", pollUrl: "/api/v1/jobs/review-job", status: "queued",
    })));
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
    expect(pollForResult).toHaveBeenCalledWith("review-job", "paid-token");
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

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ databases: [database] })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ clauses: [initialClause] })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ databases: [database] })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ clauses: [refreshedClause] })),
      );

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

    expect(fetchSpy).toHaveBeenCalledTimes(4);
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

it("preserves panel inputs and focus while Settings hides the mounted pane", () => {
  render(<App />);
  fireEvent.change(screen.getByLabelText("Review instructions (optional)"), { target: { value: "Keep this review instruction" } });
  fireEvent.click(screen.getByRole("tab", { name: "Clauses" }));
  const prompt = screen.getByLabelText("Draft a clause");
  fireEvent.change(prompt, { target: { value: "Keep this clause draft" } });
  const settings = screen.getByRole("button", { name: "Settings" });
  settings.focus();
  fireEvent.click(settings);
  expect(prompt).toBeInTheDocument();
  expect(prompt).not.toBeVisible();
  expect(prompt.closest("[inert]")).toHaveAttribute("hidden");
  expect(screen.queryByRole("tablist")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByLabelText("Draft a clause")).toBe(prompt);
  expect(prompt).toHaveValue("Keep this clause draft");
  expect(settings).toHaveFocus();
  fireEvent.click(screen.getByRole("tab", { name: "Review" }));
  expect(screen.getByLabelText("Review instructions (optional)")).toHaveValue("Keep this review instruction");
});

it("navigates tabs with arrows and Home and End using one tab stop", () => {
  render(<App />);
  const review = screen.getByRole("tab", { name: "Review" });
  review.focus();
  expect(review).toHaveAttribute("tabindex", "0");
  fireEvent.keyDown(review, { key: "ArrowLeft" });
  const history = screen.getByRole("tab", { name: "History" });
  expect(history).toHaveFocus();
  expect(history).toHaveAttribute("aria-selected", "true");
  expect(review).toHaveAttribute("tabindex", "-1");
  fireEvent.keyDown(history, { key: "ArrowRight" });
  expect(review).toHaveFocus();
  fireEvent.keyDown(review, { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "Clauses" })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(history).toHaveFocus();
  fireEvent.keyDown(history, { key: "Home" });
  expect(review).toHaveFocus();
  expect(screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0)).toEqual([review]);
});

it("describes Citations as included with Lite rather than requiring a paid plan", () => {
  render(<App />);
  const tab = screen.getByRole("tab", { name: "Citations" });
  expect(tab).toHaveAttribute("title", "Citation checking is included with Lite. Sign in from Settings.");
  expect(tab.querySelector("svg")).toBeNull();
  fireEvent.click(tab);
  expect(screen.getByText("Citation checking needs an Elefant account. Sign in from Settings.")).toBeVisible();
});

it.each([
  ["lite", 60],
  ["pro", 60],
  ["pro", 0],
] as const)("describes Citations for a signed-in %s account with limit %s", (plan, limit) => {
  vi.mocked(useAuthProvider).mockReturnValue({
    token: "signed-in-token",
    user: { entitlements: { plan, citationChecksMonthly: limit, citationChecksDaily: limit } } as MeResponse,
    tier: "paid", loading: false, login: vi.fn(), logout: vi.fn(),
  });
  render(<App />);
  const tab = screen.getByRole("tab", { name: /Citations/ });
  if (limit) {
    expect(tab).toHaveAttribute("title", "Citation checking is included with Lite.");
    expect(tab).toHaveAccessibleName("Citations");
    fireEvent.click(tab);
    expect(screen.getByRole("button", { name: "Check citations" })).toBeVisible();
  } else {
    expect(tab).not.toHaveAttribute("title");
    expect(tab).toHaveAccessibleName("Citations, not in your plan");
  }
});

it.each([
  [false, "Word", "App"],
  [false, "Outlook", "OutlookApp"],
  [false, null, "LandingPage"],
  [true, "Word", "App"],
  [true, "Outlook", "OutlookApp"],
  [true, null, "App"],
] as const)("bounds Office readiness then handles a late host with DEV=%s host=%s", async (dev, host, expected) => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubEnv("DEV", dev);
  const mount = vi.fn();
  const createRoot = vi.fn(() => ({ render: mount }));
  vi.doMock("react-dom/client", () => ({ createRoot }));
  const followOfficeTheme = vi.fn();
  vi.doMock("@/lib/theme", () => ({ followOfficeTheme }));
  let ready!: (info: { host: string | null; platform: string }) => void;
  vi.stubGlobal("Office", { onReady: (callback: typeof ready) => { ready = callback; } });
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  try {
    await import("../src/main");
    expect(createRoot).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4999);
    expect(createRoot).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(createRoot).toHaveBeenCalledOnce();
    expect(mount).toHaveBeenCalledOnce();
    const fallback = dev ? "App" : "LandingPage";
    expect(mount.mock.calls[0][0].props.children.props.children.type.name).toBe(fallback);
    vi.advanceTimersByTime(1000);
    ready({ host, platform: "PC" });
    expect(mount.mock.lastCall![0].props.children.props.children.type.name).toBe(expected);
    expect(mount).toHaveBeenCalledTimes(2);
    expect(createRoot).toHaveBeenCalledOnce();
    expect(followOfficeTheme).toHaveBeenCalledExactlyOnceWith(Office);
    ready({ host, platform: "PC" });
    vi.advanceTimersByTime(5000);
    expect(mount).toHaveBeenCalledTimes(2);
    expect(followOfficeTheme).toHaveBeenCalledOnce();
  } finally {
    root.remove();
    vi.doUnmock("react-dom/client");
    vi.doUnmock("@/lib/theme");
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.resetModules();
  }
});

it("keeps a running review and its result while Settings is open", async () => {
  vi.mocked(useAuthProvider).mockReturnValue({
    token: "token", user: null, tier: "paid", loading: false, login: vi.fn(), logout: vi.fn(),
  });
  const { isOfficeReady, getSelectedText } = await import("@/lib/office");
  vi.mocked(isOfficeReady).mockReturnValue(true);
  vi.mocked(getSelectedText).mockResolvedValue("Text to review while settings is open.");
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ jobId: "review-job", status: "queued" })));
  const { pollForResult } = await import("@/lib/polling");
  let finish!: (value: unknown) => void;
  vi.mocked(pollForResult).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  localStorage.setItem("elefant_send_ack_elefant", "1");
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Review Document" }));
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  finish({ id: "review-job", status: "completed", result: { summary: "Review finished while hidden.", issues: [] } });
  expect(await screen.findByText("Review finished while hidden.")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByText("Review finished while hidden.")).toBeVisible();
});
