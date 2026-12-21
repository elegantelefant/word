// ABOUTME: Tests for MammothPanel — legal request creation and listing.
// ABOUTME: Verifies upgrade prompt, create form validation, and request display.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { insertText, isOfficeReady } from "@/lib/office";
import { MammothPanel } from "@/components/panels/MammothPanel";
import { AuthContext, type AuthContextValue } from "@/store/auth";
import { AUTH_INITIAL } from "@/store/auth";

vi.mock("@/lib/office", () => ({
  isOfficeReady: vi.fn(() => false),
  getSelectedText: vi.fn(),
  insertText: vi.fn(),
}));

const noop = () => {};
const noopAsync = async () => {};

function renderWithAuth(overrides: Partial<AuthContextValue> = {}) {
  const auth: AuthContextValue = {
    ...AUTH_INITIAL,
    login: noopAsync,
    logout: noop,
    ...overrides,
  };
  return render(
    <AuthContext value={auth}>
      <MammothPanel />
    </AuthContext>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("MammothPanel — free tier", () => {
  it("shows upgrade prompt", () => {
    renderWithAuth();
    expect(screen.getByText(/^Mammoth comes with Elefant.s paid plans\./)).toBeInTheDocument();
  });
});

describe("MammothPanel — paid tier", () => {

    it("refreshes requests when the user clicks Refresh", async () => {
    const pendingRequest = {
      id: "r1",
      requestType: "review",
      status: "pending",
      priority: "normal",
      title: "Review NDA",
    };
    const completedRequest = {
      ...pendingRequest,
      status: "completed",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ requests: [pendingRequest], total: 1 }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ requests: [completedRequest], total: 1 }),
        ),
      );

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("pending")).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh requests" }),
    );

    await waitFor(() => {
      expect(screen.getByText("completed")).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
  const paidAuth: Partial<AuthContextValue> = { tier: "paid", token: "tok-123" };

  it("loads request list on mount", async () => {
    const requests = [
      { id: "r1", requestType: "review", status: "completed", priority: "normal", title: "Review NDA" },
      { id: "r2", requestType: "research", status: "pending", priority: "high", title: "IP Research" },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests, total: 2 })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Review NDA")).toBeInTheDocument();
    });
    expect(screen.getByText("IP Research")).toBeInTheDocument();
    expect(screen.getByText("review")).toBeInTheDocument();
    expect(screen.getByText("research")).toBeInTheDocument();
    expect(screen.getByText("completed")).toBeInTheDocument();
    expect(screen.getByText("pending")).toBeInTheDocument();
  });

  it("refetches requests when the panel becomes active again", async () => {
    const pendingRequest = {
      id: "r1",
      requestType: "review",
      status: "pending",
      priority: "normal",
      title: "Review NDA",
    };
    const completedRequest = {
      ...pendingRequest,
      status: "completed",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ requests: [pendingRequest], total: 1 }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ requests: [completedRequest], total: 1 }),
        ),
      );

    const auth: AuthContextValue = {
      ...AUTH_INITIAL,
      tier: "paid",
      token: "tok-123",
      login: noopAsync,
      logout: noop,
    };

    const { rerender } = render(
      <AuthContext value={auth}>
        <MammothPanel active />
      </AuthContext>,
    );

    await waitFor(() => {
      expect(screen.getByText("pending")).toBeInTheDocument();
    });

    rerender(
      <AuthContext value={auth}>
        <MammothPanel active={false} />
      </AuthContext>,
    );
    rerender(
      <AuthContext value={auth}>
        <MammothPanel active />
      </AuthContext>,
    );

    await waitFor(() => {
      expect(screen.getByText("completed")).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("shows empty state when no requests", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [], total: 0 })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("No legal requests yet.")).toBeInTheDocument();
    });
  });

  it("toggles between list and create views", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [], total: 0 })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("No legal requests yet.")).toBeInTheDocument();
    });

    // Switch to create view
    fireEvent.click(screen.getByText("+ New"));
    expect(screen.getByPlaceholderText("Request title...")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Request title" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Description / context" })).toBeInTheDocument();
    expect(screen.getByText("Create Request")).toBeInTheDocument();

    // Switch back to list
    fireEvent.click(screen.getByText("Requests"));
    expect(screen.getByText("No legal requests yet.")).toBeInTheDocument();
  });

  it("create form shows type and priority selectors", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [], total: 0 })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("+ New")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("+ New"));

    const selects = screen.getAllByRole("combobox");
    expect(selects).toHaveLength(2);
    // With no visible labels or placeholders, the brief requires no new wording.
    expect(selects[0]).not.toHaveAttribute("aria-label");
    expect(selects[1]).not.toHaveAttribute("aria-label");

    // Type selector
    const typeOptions = [...selects[0]!.querySelectorAll("option")].map((o) => o.textContent);
    expect(typeOptions).toEqual(["Review", "Research", "Draft", "Extraction", "Analysis"]);

    // Priority selector
    const priorityOptions = [...selects[1]!.querySelectorAll("option")].map((o) => o.textContent);
    expect(priorityOptions).toEqual(["Low", "Normal", "High", "Urgent"]);
  });

  it("validates title is required on submit", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [], total: 0 })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      fireEvent.click(screen.getByText("+ New"));
    });

    // Submit without title
    fireEvent.click(screen.getByText("Create Request"));

    expect(screen.getByText("Title is required.")).toBeInTheDocument();
  });

  it("submits create form and refreshes list", async () => {
    const created = { id: "r1", requestType: "review", status: "pending", priority: "normal", title: "New Request" };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [], total: 0 })))  // initial load
      .mockResolvedValueOnce(new Response(JSON.stringify(created)))  // create
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [created], total: 1 })));  // refresh

    renderWithAuth(paidAuth);

    await waitFor(() => {
      fireEvent.click(screen.getByText("+ New"));
    });

    fireEvent.change(screen.getByPlaceholderText("Request title..."), { target: { value: "New Request" } });
    fireEvent.click(screen.getByText("Create Request"));

    await waitFor(() => {
      expect(screen.getByText("New Request")).toBeInTheDocument();
    });
    const createCall = vi.mocked(fetch).mock.calls.find(([, options]) => options?.method === "POST")!;
    expect(JSON.parse(createCall[1]!.body as string)).toEqual({
      requestType: "review", title: "New Request", priority: "normal",
    });
  });

  it.each(["feature_disabled", "backend_error"])("shows enablement copy without retry for the 403 %s fixture", async (reason) => {
    const denial = "Mammoth is available on custom plans. Talk to us.";

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [], total: 0 })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            statusCode: 403,
            statusMessage: reason,
            data: { error: true, code: "FORBIDDEN", message: denial },
          }),
          { status: 403 },
        ),
      );

    renderWithAuth(paidAuth);
    await waitFor(() => fireEvent.click(screen.getByText("+ New")));
    fireEvent.change(screen.getByPlaceholderText("Request title..."), {
      target: { value: "Custom plan request" },
    });
    fireEvent.click(screen.getByText("Create Request"));

    await waitFor(() => expect(screen.getByText("Mammoth deep research isn't switched on for your organisation yet. Email ping@elefant.legal with your organisation name and we'll enable it.")).toBeInTheDocument());
    expect(screen.queryByText(/Talk to us/)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Create Request")).toBeInTheDocument();
    expect(screen.queryByText(/Retry/i)).not.toBeInTheDocument();
  });

  it("shows error when list load fails", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Server Error", { status: 500 }));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(
        screen.getByText("Something went wrong while contacting Elefant. Please try again."),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Server Error/)).not.toBeInTheDocument();
      });
  });

  it("shows request description when present", async () => {
    const requests = [
      { id: "r1", requestType: "review", status: "completed", priority: "normal", title: "NDA Review", description: "Please check indemnity clauses" },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests, total: 1 })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Please check indemnity clauses")).toBeInTheDocument();
    });
  });

  it("opens completed output and inserts it at the cursor", async () => {
    const requests = [
      { id: "r1", requestType: "review", status: "completed", priority: "normal", title: "Done", result: { output: "First line\nSecond line" } },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ requests, total: 1 })));

    renderWithAuth(paidAuth);

    fireEvent.click(await screen.findByRole("button", { name: "View result" }));
    expect(screen.getByText(/First line/)).toHaveClass("whitespace-pre-wrap");
    expect(screen.getByText(/First line/).textContent).toBe("First line\nSecond line");
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(insertText).mockResolvedValueOnce();
    fireEvent.click(screen.getByRole("button", { name: "Insert at cursor" }));
    await waitFor(() => expect(insertText).toHaveBeenCalledWith("First line\nSecond line"));
    vi.mocked(insertText).mockRejectedValueOnce(new Error("Insertion failed"));
    fireEvent.click(screen.getByRole("button", { name: "Insert at cursor" }));
    expect(await screen.findByText("Insertion failed")).toHaveClass("text-destructive");
  });
});

describe("MammothPanel — token change", () => {
  it("reloads requests with the new token", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(JSON.stringify({ requests: [], total: 0 })),
    );
    const authFor = (token: string): AuthContextValue => ({ ...AUTH_INITIAL, tier: "paid", token, login: noopAsync, logout: noop });
    const { rerender } = render(<AuthContext value={authFor("tok-1")}><MammothPanel active /></AuthContext>);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    rerender(<AuthContext value={authFor("tok-2")}><MammothPanel active /></AuthContext>);

    await waitFor(() => {
      expect(fetchSpy.mock.calls.map(([, init]) => new Headers(init?.headers).get("Authorization"))).toContain("Bearer tok-2");
    });
  });
});

it("distinguishes a submitted request from a failed refresh without resubmitting", async () => {
  const created = { id: "r1", requestType: "review", status: "pending", priority: "normal", title: "Review NDA" };
  const fetchSpy = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [] })))
    .mockResolvedValueOnce(new Response(JSON.stringify(created)))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [created] })));
  renderWithAuth({ tier: "paid", token: "tok" });
  await screen.findByText("No legal requests yet.");
  fireEvent.click(screen.getByRole("button", { name: "+ New" }));
  fireEvent.change(screen.getByLabelText("Request title"), { target: { value: "Review NDA" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Request" }));
  expect(await screen.findByText("Couldn’t refresh requests. Use Refresh to try again.")).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Request submitted.");
  expect(screen.queryByRole("button", { name: "Create Request" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh requests" }));
  await screen.findByText("Review NDA");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("keeps the form and distinguishes a submission failure", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(JSON.stringify({ requests: [] })))
    .mockRejectedValueOnce(new Error("Offline"));
  renderWithAuth({ tier: "paid", token: "tok" });
  await screen.findByText("No legal requests yet.");
  fireEvent.click(screen.getByRole("button", { name: "+ New" }));
  fireEvent.change(screen.getByLabelText("Request title"), { target: { value: "Review NDA" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Request" }));
  expect(await screen.findByText(/^Couldn’t submit the request\. Your form is still here\./)).toBeInTheDocument();
  expect(screen.getByLabelText("Request title")).toHaveValue("Review NDA");
  expect(screen.getByRole("button", { name: "Create Request" })).toBeEnabled();
  expect(screen.queryByText("Request submitted.")).toBeNull();
});
