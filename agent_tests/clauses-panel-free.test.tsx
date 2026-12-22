// ABOUTME: Tests the Clauses tab for a signed-out user: drafting with their own Gemini key (BYOK).
// ABOUTME: Uses the real panel and a fake BYOK agent; insertion regressions also exercise the real Word helper.

import { webcrypto, createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ClausesPanel } from "@/components/panels/ClausesPanel";
import { AuthContext, AUTH_INITIAL } from "@/store/auth";
import { SettingsContext } from "@/store/settings";
import { UpsellContext } from "@/store/upsell";
import { insertText, isOfficeReady } from "@/lib/office";
import { runDraft } from "@/lib/agent";

vi.mock("@/lib/office", () => ({
  isOfficeReady: vi.fn(() => true),
  insertText: vi.fn(async () => {}),
  getSelectedText: vi.fn(async () => "The Supplier shall deliver the Goods."),
}));
vi.mock("@/lib/agent", () => ({ runDraft: vi.fn() }));

function renderFree({ apiKey = "AIza-test", upsell = true } = {}) {
  return render(
    <UpsellContext value={upsell}>
      <SettingsContext value={{ settings: { apiKey, model: "gemini-4-hydrogen" }, updateSettings: vi.fn() }}>
        <AuthContext value={{ ...AUTH_INITIAL, login: async () => {}, logout: () => {} }}>
          <ClausesPanel />
        </AuthContext>
      </SettingsContext>
    </UpsellContext>,
  );
}

beforeEach(() => {
  vi.mocked(insertText).mockReset().mockResolvedValue();
  vi.mocked(runDraft).mockReset();
  vi.mocked(isOfficeReady).mockReturnValue(true);
  localStorage.clear();
  // These flows start with an acknowledged key; google-notice.test.tsx covers first use.
  vi.stubGlobal("crypto", webcrypto);
  localStorage.setItem(`elefant_google_notice_ack_${createHash("sha256").update("AIza-test").digest("hex")}`, "1");
});

afterEach(() => vi.unstubAllGlobals());

describe("ClausesPanel — signed out, own Gemini key", () => {
  it("drafts with the user's key and model and inserts the clause at the cursor", async () => {
    vi.mocked(runDraft).mockResolvedValue("The Buyer shall pay within 30 days.");
    renderFree();

    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "a payment clause" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));

    await waitFor(() => expect(insertText).toHaveBeenCalledWith("The Buyer shall pay within 30 days.", "end"));
    expect(runDraft).toHaveBeenCalledWith("AIza-test", "gemini-4-hydrogen", "a payment clause", "The Supplier shall deliver the Goods.");
    expect(screen.getByText("Inserted at the cursor. Undo with Ctrl+Z (Cmd+Z on Mac).")).toBeInTheDocument();
  });

  it("shows Gemini's error and inserts nothing when drafting fails", async () => {
    vi.mocked(runDraft).mockRejectedValue(new Error("Gemini's usage limit was reached. Try again in a little while."));
    renderFree();

    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "a payment clause" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));

    expect(await screen.findByText("Gemini's usage limit was reached. Try again in a little while.")).toBeInTheDocument();
    expect(insertText).not.toHaveBeenCalled();
  });

  it("asks for a Gemini key instead of drafting when none is set", () => {
    renderFree({ apiKey: "" });
    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "a payment clause" } });
    expect(screen.getByRole("button", { name: "Draft clause" })).toBeDisabled();
    expect(screen.getByText("Add your Gemini API key in Settings to draft.")).toBeInTheDocument();
  });

  it("says once, quietly, that signed-in drafting is better", () => {
    renderFree();
    expect(screen.getByText("Signed in, Elefant drafts with its own models. Paid plans add your clause library.")).toBeInTheDocument();
  });

  it("says drafting needs Word when the pane runs outside Word", async () => {
    vi.mocked(isOfficeReady).mockReturnValue(false);
    renderFree();
    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "a payment clause" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));
    expect(await screen.findByText("Drafting needs Microsoft Word: open Elefant from the Word ribbon.")).toBeInTheDocument();
    expect(runDraft).not.toHaveBeenCalled();
  });

  it("shows the signed-in line only to signed-out users", () => {
    render(
      <SettingsContext value={{ settings: { apiKey: "AIza-test", model: "gemini-4-hydrogen" }, updateSettings: vi.fn() }}>
        <AuthContext value={{ ...AUTH_INITIAL, token: "lite-token", login: async () => {}, logout: () => {} }}>
          <ClausesPanel />
        </AuthContext>
      </SettingsContext>,
    );
    expect(screen.queryByText(/Signed in, Elefant drafts with its own models/)).toBeNull();
  });

  it("drops that line where upsell is off", () => {
    renderFree({ upsell: false });
    expect(screen.queryByText(/Signed in, Elefant drafts with its own models/)).toBeNull();
  });
});

describe("draft insertion regressions (#140)", () => {
  it("separates the drafted clause from the following paragraph text in Word", async () => {
    const office = await vi.importActual<typeof import("@/lib/office")>("@/lib/office");
    let documentText = "The next sentence.";
    const wordInsert = vi.fn((text: string, location: string) => {
      expect(location).toBe("End");
      documentText = text + documentText;
    });
    const sync = vi.fn(async () => {});
    vi.stubGlobal("Word", {
      InsertLocation: { end: "End", replace: "Replace" },
      run: async (callback: (ctx: unknown) => Promise<void>) => callback({
        document: { getSelection: () => ({ insertText: wordInsert }) }, sync,
      }),
    });
    vi.mocked(insertText).mockImplementation(office.insertText);
    vi.mocked(runDraft).mockResolvedValue("The Buyer shall pay within 30 days.");
    renderFree();
    fireEvent.change(screen.getByLabelText("Draft a clause"), { target: { value: "a payment clause" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));

    await screen.findByText("Inserted at the cursor. Undo with Ctrl+Z (Cmd+Z on Mac).");
    expect(documentText).toBe("The Buyer shall pay within 30 days.\rThe next sentence.");
    expect(wordInsert).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it.each(["\r", "\n", "\r\n"])("preserves an existing trailing paragraph break %j", async (ending) => {
    const office = await vi.importActual<typeof import("@/lib/office")>("@/lib/office");
    const wordInsert = vi.fn();
    vi.stubGlobal("Word", {
      InsertLocation: { end: "End", replace: "Replace" },
      run: async (callback: (ctx: unknown) => Promise<void>) => callback({
        document: { getSelection: () => ({ insertText: wordInsert }) }, sync: async () => {},
      }),
    });
    await office.insertText(`Drafted clause.${ending}`, "end");
    expect(wordInsert).toHaveBeenCalledWith(`Drafted clause.${ending}`, "End");
    await office.insertText("Inline replacement.", "replace");
    expect(wordInsert).toHaveBeenLastCalledWith("Inline replacement.", "Replace");
  });

  it.each(["textarea", "input", "select", "button"])("blurs the active %s only after successful insertion", async (tag) => {
    let finishInsert!: () => void;
    vi.mocked(insertText).mockImplementation(() => new Promise<void>((resolve) => { finishInsert = resolve; }));
    vi.mocked(runDraft).mockResolvedValue("Drafted clause.");
    const { container } = renderFree();
    const prompt = screen.getByLabelText("Draft a clause");
    fireEvent.change(prompt, { target: { value: "a payment clause" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));
    const control = tag === "textarea" ? prompt : document.createElement(tag);
    if (control !== prompt) container.append(control);
    (control as HTMLElement).focus();
    await waitFor(() => expect(insertText).toHaveBeenCalled());
    expect(control).toHaveFocus();

    await act(async () => finishInsert());
    expect(control).not.toHaveFocus();
    expect(screen.getByText("Inserted at the cursor. Undo with Ctrl+Z (Cmd+Z on Mac).")).toBeInTheDocument();
  });

  it("keeps the prompt focused and shows no undo notice when insertion fails", async () => {
    vi.mocked(insertText).mockRejectedValue(new Error("Word insertion failed."));
    vi.mocked(runDraft).mockResolvedValue("Drafted clause.");
    renderFree();
    const prompt = screen.getByLabelText("Draft a clause");
    fireEvent.change(prompt, { target: { value: "a payment clause" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft clause" }));
    prompt.focus();

    await screen.findByText("Word insertion failed.");
    expect(prompt).toHaveFocus();
    expect(screen.queryByText("Inserted at the cursor. Undo with Ctrl+Z (Cmd+Z on Mac).")).toBeNull();
  });
});
