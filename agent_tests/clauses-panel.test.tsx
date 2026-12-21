// ABOUTME: Tests for ClausesPanel — database listing, clause search, expand/insert.
// ABOUTME: Verifies upgrade prompt for free tier and paid-tier data flow.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { ClausesPanel } from "@/components/panels/ClausesPanel";
import { AuthContext, type AuthContextValue } from "@/store/auth";
import { AUTH_INITIAL } from "@/store/auth";
import { SettingsContext } from "@/store/settings";
import { getSelectedText, insertText, isOfficeReady } from "@/lib/office";

vi.mock("@/lib/office", () => ({
  isOfficeReady: vi.fn(() => false),
  insertText: vi.fn(),
  getSelectedText: vi.fn(async () => "selected words"),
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
    <SettingsContext value={{ settings: { apiKey: "", model: "gemini-4-hydrogen" }, updateSettings: noop }}>
      <AuthContext value={auth}>
        <ClausesPanel />
      </AuthContext>
    </SettingsContext>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("ClausesPanel — free tier", () => {
  it("shows upgrade prompt", () => {
    renderWithAuth();
    expect(screen.getByText(/^Clause search comes with Elefant.s paid plans\./)).toBeInTheDocument();
  });
});

describe("ClausesPanel — paid tier", () => {
  const paidAuth: Partial<AuthContextValue> = { tier: "paid", token: "tok-123" };

  it("lists suggested clauses for the selected text in server order", async () => {
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("selected words");
    vi.mocked(getSelectedText).mockClear();
    vi.mocked(insertText).mockClear();
    const suggestions = [
      { clauseId: "s2", name: "Zulu clause", content: "First suggested text", similarity: 0.9, relevance: "Related", recommended: true },
      { clauseId: "s1", name: "Alpha clause", content: "Second suggested text", similarity: 0.8, relevance: "Related", recommended: false },
    ];
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }, { id: "db2" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [{ id: "old", name: "Old clause", content: "old text" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ suggestions })));

    renderWithAuth(paidAuth);
    await screen.findByText("No clauses in this database.");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "db2" } });
    await screen.findByText("Old clause");
    fireEvent.change(screen.getByPlaceholderText("Search clauses..."), { target: { value: "old" } });
    fireEvent.click(screen.getByRole("button", { name: "Suggest from selection" }));

    await screen.findByText("Zulu clause");
    expect(getSelectedText).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[3]!;
    expect(String(url)).toMatch(/\/clause-databases\/db2\/suggest$/);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ context: "selected words" });
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer tok-123");
    expect(screen.getAllByRole("button", { name: /Zulu clause|Alpha clause/ }).map((button) => button.textContent))
      .toEqual(["Zulu clause+", "Alpha clause+"]);
    expect(screen.queryByText("Old clause")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Zulu clause"));
    expect(screen.getByText("First suggested text")).toBeInTheDocument();
    expect(screen.queryByText("Second suggested text")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Insert into document" }));
    await waitFor(() => expect(insertText).toHaveBeenCalledWith("First suggested text"));
    fireEvent.click(screen.getByText("Alpha clause"));
    expect(screen.queryByText("First suggested text")).not.toBeInTheDocument();
    expect(screen.getByText("Second suggested text")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Alpha clause"));
    expect(screen.queryByText("Second suggested text")).not.toBeInTheDocument();
  });

  it.each([
    ["", "Select some text in your document to suggest clauses."],
    ["   ", "Select some text in your document to suggest clauses."],
    ["x".repeat(10_001), "Select no more than 10,000 characters to suggest clauses."],
  ])("rejects an invalid selection without sending it (%#. case)", async (selection, message) => {
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue(selection);
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [] })));
    renderWithAuth(paidAuth);
    await screen.findByText("No clauses in this database.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Suggest from selection" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Suggest from selection" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Suggest from selection" })).toBeEnabled();
  });

  it("accepts a selection of exactly 10,000 characters", async () => {
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("x".repeat(10_000));
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ suggestions: [] })));
    renderWithAuth(paidAuth);
    await screen.findByText("No clauses in this database.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Suggest from selection" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Suggest from selection" }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
    expect(JSON.parse(String(fetchSpy.mock.calls[2]![1]?.body))).toEqual({ context: "x".repeat(10_000) });
  });

  it("shows the error line when suggestion fails", async () => {
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(getSelectedText).mockResolvedValue("selected words");
    let resolveClauses!: (response: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveClauses = resolve; }))
      .mockResolvedValueOnce(new Response("Suggestion failed", { status: 500 }));

    renderWithAuth(paidAuth);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Suggest from selection" })).toBeDisabled();
    await act(async () => { resolveClauses(new Response(JSON.stringify({ clauses: [] }))); });
    await screen.findByText("No clauses in this database.");
    expect(screen.getByRole("button", { name: "Suggest from selection" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Suggest from selection" }));

    expect(await screen.findByText("Something went wrong while contacting Elefant. Please try again."))
      .toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[2]![0]).toMatch(/\/clause-databases\/db1\/suggest$/);
    expect(screen.getByRole("button", { name: "Suggest from selection" })).toBeEnabled();
  });

  it("loads databases on mount", async () => {
    const dbs = [{ id: "db1", name: "Standard Clauses", clauseCount: 42 }];
    const clauses = [
      { id: "c1", name: "Indemnity", content: "The party shall indemnify...", category: "Liability" },
      { id: "c2", name: "Force Majeure", content: "Neither party shall be liable...", category: null },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: dbs })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Indemnity")).toBeInTheDocument();
    });
    expect(screen.getByText("Force Majeure")).toBeInTheDocument();
  });

  it("refetches databases and clauses when the panel becomes active again", async () => {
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

    const auth = {
      ...AUTH_INITIAL,
      tier: "paid" as const,
      token: "tok-123",
      login: noopAsync,
      logout: noop,
    };
    const { rerender } = render(
      <AuthContext value={auth}>
        <ClausesPanel active />
      </AuthContext>,
    );

    await waitFor(() => {
      expect(screen.getByText("Initial Clause")).toBeInTheDocument();
    });
    rerender(
      <AuthContext value={auth}>
        <ClausesPanel active={false} />
      </AuthContext>,
    );
    rerender(
      <AuthContext value={auth}>
        <ClausesPanel active />
      </AuthContext>,
    );

    await waitFor(() => {
      expect(screen.getByText("Refreshed Clause")).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
    it("refreshes databases and clauses when the user clicks Refresh", async () => {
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

    const auth = {
      ...AUTH_INITIAL,
      tier: "paid" as const,
      token: "tok-123",
      login: noopAsync,
      logout: noop,
    };

    render(
      <AuthContext value={auth}>
        <ClausesPanel active />
      </AuthContext>,
    );

    await waitFor(() => {
      expect(screen.getByText("Initial Clause")).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh clauses" }),
    );

    await waitFor(() => {
      expect(screen.getByText("Refreshed Clause")).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
  it("shows database selector when multiple databases", async () => {
    const dbs = [
      { id: "db1", name: "Standard", clauseCount: 10 },
      { id: "db2", name: "Custom", clauseCount: 5 },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: dbs })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [] })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByRole("combobox")).toBeInTheDocument();
    });

    // With no visible label or placeholder, the brief requires no new wording.
    expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-label");
    const options = [...screen.getByRole("combobox").querySelectorAll("option")];
    expect(options).toHaveLength(2);
    expect(options[0]!.textContent).toBe("Standard (10)");
    expect(options[1]!.textContent).toBe("Custom (5)");
  });

  it("loads the selected database's clauses when switching databases", async () => {
    const dbs = [
      { id: "db1", name: "Standard", clauseCount: 1 },
      { id: "db2", name: "Custom", clauseCount: 1 },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: dbs })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [{ id: "c1", name: "Standard Clause", content: "a" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [{ id: "c2", name: "Custom Clause", content: "b" }] })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Standard Clause")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "db2" } });

    await waitFor(() => {
      expect(screen.getByText("Custom Clause")).toBeInTheDocument();
    });
  });

  it("ignores a superseded database's clauses that resolve late", async () => {
    const dbs = [
      { id: "db1", name: "Standard", clauseCount: 1 },
      { id: "db2", name: "Custom", clauseCount: 1 },
    ];
    let resolveStale!: (response: Response) => void;

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: dbs })))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveStale = resolve; }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [{ id: "c2", name: "Custom Clause", content: "b" }] })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByRole("combobox")).toBeInTheDocument();
    });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "db2" } });
    await waitFor(() => {
      expect(screen.getByText("Custom Clause")).toBeInTheDocument();
    });

    resolveStale(new Response(JSON.stringify({ clauses: [{ id: "c1", name: "Standard Clause", content: "a" }] })));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Refresh clauses" })).toBeEnabled();
    });
    expect(screen.queryByText("Standard Clause")).not.toBeInTheDocument();
  });

  it("keeps Refresh disabled until every in-flight load settles", async () => {
    let resolveClauses!: (response: Response) => void;

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockReturnValueOnce(new Promise<Response>((resolve) => { resolveClauses = resolve; }));

    const auth = {
      ...AUTH_INITIAL,
      tier: "paid" as const,
      token: "tok-123",
      login: noopAsync,
      logout: noop,
    };
    const { rerender } = render(
      <AuthContext value={auth}>
        <ClausesPanel active />
      </AuthContext>,
    );

    await waitFor(() => {
      expect(screen.getByText("No clauses in this database.")).toBeInTheDocument();
    });
    rerender(
      <AuthContext value={auth}>
        <ClausesPanel active={false} />
      </AuthContext>,
    );
    rerender(
      <AuthContext value={auth}>
        <ClausesPanel active />
      </AuthContext>,
    );
    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(4);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByRole("button", { name: "Refresh clauses" })).toBeDisabled();

    resolveClauses(new Response(JSON.stringify({ clauses: [] })));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Refresh clauses" })).toBeEnabled();
    });
  });

  it("filters clauses by search text", async () => {
    const clauses = [
      { id: "c1", name: "Indemnity", content: "indemnify and hold harmless" },
      { id: "c2", name: "Termination", content: "either party may terminate" },
    ];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Indemnity")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole("textbox", { name: "Search clauses" }), { target: { value: "terminate" } });

    expect(screen.queryByText("Indemnity")).not.toBeInTheDocument();
    expect(screen.getByText("Termination")).toBeInTheDocument();
  });

  it("expands and collapses clause content", async () => {
    const clauses = [{ id: "c1", name: "Indemnity", content: "Full indemnity clause text here." }];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Indemnity")).toBeInTheDocument();
    });

    // Content not visible initially
    expect(screen.queryByText("Full indemnity clause text here.")).not.toBeInTheDocument();

    // Click to expand
    fireEvent.click(screen.getByText("Indemnity"));
    expect(screen.getByText("Full indemnity clause text here.")).toBeInTheDocument();
    expect(screen.getByText("Insert into document")).toBeInTheDocument();

    // Click to collapse
    fireEvent.click(screen.getByText("Indemnity"));
    expect(screen.queryByText("Full indemnity clause text here.")).not.toBeInTheDocument();
  });

  it("shows category badge", async () => {
    const clauses = [{ id: "c1", name: "Indemnity", content: "text", category: "Liability" }];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Liability")).toBeInTheDocument();
    });
  });

  it("shows empty state when no clauses", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses: [] })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("No clauses in this database.")).toBeInTheDocument();
    });
  });

  it("shows empty state for search with no matches", async () => {
    const clauses = [{ id: "c1", name: "Indemnity", content: "text" }];

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1" }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(screen.getByText("Indemnity")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText("Search clauses..."), { target: { value: "zzzzz" } });
    expect(screen.getByText("No matching clauses.")).toBeInTheDocument();
  });

  it("shows error when database load fails", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Server Error", { status: 500 }));

    renderWithAuth(paidAuth);

    await waitFor(() => {
      expect(
        screen.getByText("Something went wrong while contacting Elefant. Please try again."),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Server Error|500/)).not.toBeInTheDocument();
    });
  });
});

describe("ClausesPanel — reloads and races", () => {
  const dbs = [
    { id: "db1", name: "Standard", clauseCount: 1 },
    { id: "db2", name: "Custom", clauseCount: 1 },
  ];
  const dbList = "/clause-databases";
  const clausesFor = (db: string) => ({ clauses: [{ id: db, name: `${db} Clause`, content: db }] });
  const authFor = (token: string) => ({ ...AUTH_INITIAL, tier: "paid" as const, token, login: noopAsync, logout: noop });

  type Pending = { url: string; auth: string | null; resolve: (r: Response) => void };
  let pending: Pending[];

  beforeEach(() => {
    pending = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      new Promise<Response>((resolve) => {
        pending.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization"), resolve });
      }),
    );
  });

  async function settle(match: string, body: unknown) {
    await waitFor(() => expect(pending.some((p) => p.url.includes(match))).toBe(true));
    const [p] = pending.splice(pending.findIndex((q) => q.url.includes(match)), 1);
    await act(async () => { p!.resolve(new Response(JSON.stringify(body))); });
  }

  async function mount(token = "tok-1") {
    const view = render(<AuthContext value={authFor(token)}><ClausesPanel active /></AuthContext>);
    await settle(dbList, { databases: dbs });
    await settle("/db1/clauses", clausesFor("db1"));
    await screen.findByText("db1 Clause");
    return view;
  }

  it("keeps the selected database's clauses when Refresh resolves after a switch", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Refresh clauses" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "db2" } });
    await settle("/db2/clauses", clausesFor("db2"));
    await settle(dbList, { databases: dbs });
    while (pending.some((p) => p.url.includes("/clauses"))) {
      const url = pending.find((p) => p.url.includes("/clauses"))!.url;
      await settle(url, clausesFor(url.includes("db1") ? "db1" : "db2"));
    }

    expect(screen.getByText("db2 Clause")).toBeInTheDocument();
    expect(screen.queryByText("db1 Clause")).not.toBeInTheDocument();
  });

  it("shows a failed database reload after Refresh even when clauses load", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Refresh clauses" }));
    await waitFor(() => expect(pending.some((p) => p.url.endsWith(dbList))).toBe(true));
    const [dbLoad] = pending.splice(pending.findIndex((p) => p.url.endsWith(dbList)), 1);
    await act(async () => { dbLoad!.resolve(new Response("Server Error", { status: 500 })); });
    await settle("/db1/clauses", clausesFor("db1"));

    expect(
      screen.getByText("Something went wrong while contacting Elefant. Please try again."),
    ).toBeInTheDocument();
  });

  it("falls back to the first database when the selected one disappears on refresh", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Refresh clauses" }));
    await settle(dbList, { databases: [dbs[1], { id: "db3", name: "Other", clauseCount: 0 }] });
    while (pending.some((p) => p.url.includes("/db1/clauses"))) {
      await settle("/db1/clauses", clausesFor("db1"));
    }
    await settle("/db2/clauses", clausesFor("db2"));

    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("db2");
    expect(screen.getByText("db2 Clause")).toBeInTheDocument();
    expect(screen.queryByText("db1 Clause")).not.toBeInTheDocument();
  });

  it("keeps a failed database reload visible when the user then switches database", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Refresh clauses" }));
    await waitFor(() => expect(pending.some((p) => p.url.endsWith(dbList))).toBe(true));
    const [dbLoad] = pending.splice(pending.findIndex((p) => p.url.endsWith(dbList)), 1);
    await act(async () => { dbLoad!.resolve(new Response("Server Error", { status: 500 })); });
    await settle("/db1/clauses", clausesFor("db1"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "db2" } });
    await settle("/db2/clauses", clausesFor("db2"));

    expect(
      screen.getByText("Something went wrong while contacting Elefant. Please try again."),
    ).toBeInTheDocument();
  });

  it("reloads with the new token when the token changes", async () => {
    const view = await mount("tok-1");
    view.rerender(<AuthContext value={authFor("tok-2")}><ClausesPanel active /></AuthContext>);

    await waitFor(() => {
      expect(pending.map((p) => p.auth)).toContain("Bearer tok-2");
    });
  });

  it("keeps Refresh disabled while a superseded databases load is still in flight", async () => {
    const view = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Refresh clauses" }));
    view.rerender(<AuthContext value={authFor("tok-1")}><ClausesPanel active={false} /></AuthContext>);
    view.rerender(<AuthContext value={authFor("tok-1")}><ClausesPanel active /></AuthContext>);
    await waitFor(() => expect(pending.filter((p) => p.url.endsWith(dbList))).toHaveLength(2));

    await settle(dbList, { databases: dbs });
    while (pending.some((p) => p.url.includes("/clauses"))) {
      await settle("/db1/clauses", clausesFor("db1"));
    }

    expect(pending.some((p) => p.url.endsWith(dbList))).toBe(true);
    expect(screen.getByRole("button", { name: "Refresh clauses" })).toBeDisabled();
  });
});

describe("ClausesPanel — draft in place", () => {
  const auth = { ...AUTH_INITIAL, tier: "paid" as const, token: "tok-123", login: noopAsync, logout: noop };

  it("inserts the drafted clause at the end of the selection and tells the user how to undo", async () => {
    vi.mocked(isOfficeReady).mockReturnValue(true);
    const bodies: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/draft")) {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ jobId: "j1" }));
      }
      if (url.endsWith("/jobs/j1")) return new Response(JSON.stringify({ id: "j1", status: "completed" }));
      if (url.endsWith("/jobs/j1/result")) {
        return new Response(JSON.stringify({ id: "j1", status: "completed", result: { draft: "DRAFTED CLAUSE", warnings: [] } }));
      }
      if (url.endsWith("/clause-databases")) return new Response(JSON.stringify({ databases: [] }));
      return new Response(JSON.stringify({ clauses: [] }));
    });

    render(<AuthContext value={auth}><ClausesPanel /></AuthContext>);
    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "a mutual NDA term" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));

    expect(await screen.findByText("Inserted at the cursor. Undo with Ctrl+Z (Cmd+Z on Mac).")).toBeInTheDocument();
    expect(insertText).toHaveBeenCalledWith("DRAFTED CLAUSE", "end");
    expect(screen.getByText(/generated by AI and can be wrong/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Report a problem/ })).toHaveAttribute("href", "https://elefant.legal/resources/support");
    expect(bodies).toEqual([{ prompt: "a mutual NDA term", supplementContext: "selected words" }]);
  });

  it("shows the error line and inserts nothing when drafting fails", async () => {
    vi.mocked(isOfficeReady).mockReturnValue(true);
    vi.mocked(insertText).mockClear();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/draft")) return new Response("boom", { status: 500 });
      if (url.endsWith("/clause-databases")) return new Response(JSON.stringify({ databases: [] }));
      return new Response(JSON.stringify({ clauses: [] }));
    });

    render(<AuthContext value={auth}><ClausesPanel /></AuthContext>);
    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));

    expect(
      await screen.findByText("Something went wrong while contacting Elefant. Please try again."),
    ).toBeInTheDocument();
    expect(insertText).not.toHaveBeenCalled();
  });
});

it("clears search and suggestions and names their database and selection scope", async () => {
  vi.mocked(isOfficeReady).mockReturnValue(true);
  vi.mocked(getSelectedText).mockResolvedValue("selected words");
  const clauses = [{ id: "c1", name: "Library clause", content: "Library text" }];
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(JSON.stringify({ databases: [{ id: "db1", name: "Standard" }] })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ suggestions: [] })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ clauses })));
  renderWithAuth({ tier: "paid", token: "tok-123" });
  await screen.findByText("Library clause");
  expect(screen.getByText("Clauses in Standard.")).toBeInTheDocument();
  expect(screen.getByText("Suggestions use only selected text, not the whole document.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search clauses"), { target: { value: "absent" } });
  expect(screen.queryByText("Library clause")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByLabelText("Search clauses")).toHaveValue("");
  expect(screen.getByText("Library clause")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Suggest from selection" }));
  await screen.findByText("Suggestions from your selection in Standard.");
  fireEvent.click(screen.getByRole("button", { name: "Clear suggestions" }));
  await screen.findByText("Library clause");
  expect(screen.getByText("Clauses in Standard.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Clear suggestions" })).toBeNull();
});
