// ABOUTME: Tests for the Teams tab's shell: first-run way forward and the page shown before the script runs.
// ABOUTME: Renders the real TeamsApp; reads teams.html as served.

import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { TeamsApp } from "@/TeamsApp";
import { clearToken, saveToken } from "@/api/auth";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
  vi.unstubAllGlobals();
});

describe("TeamsApp", () => {
  it("shows a signed-out user where to sign up for an Elefant account", () => {
    render(<TeamsApp />);
    expect(screen.getByRole("link", { name: /Sign up/ })).toHaveAttribute("href", "https://elefant.legal/sign-up");
  });

  it("marks the sign-up link as leaving Teams with a pop-out icon", () => {
    render(<TeamsApp />);
    const link = screen.getByRole("link", { name: /Sign up/ });
    expect(within(link).getByRole("img", { name: "Opens outside Teams" })).toBeInTheDocument();
  });

  it("does not offer sign-up while a returning user's saved session is still being checked", () => {
    // The profile request never answers, so the session stays in its checking state.
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    saveToken("saved.jwt.token");
    render(<TeamsApp />);
    expect(screen.queryByRole("link", { name: /Sign up/ })).not.toBeInTheDocument();
  });

  it("offers no sign-up link on Teams mobile, where the store bars upsell", () => {
    render(<TeamsApp upsell={false} />);
    expect(screen.queryByRole("link", { name: /Sign up/ })).not.toBeInTheDocument();
  });

  it("does not say signing in unlocks more features on Teams mobile, yet still offers sign-in", () => {
    render(<TeamsApp upsell={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Settings & sign in" }));
    expect(screen.queryByText(/Sign in for full features/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in to Elefant" })).toBeInTheDocument();
  });

  it("shows the version at the bottom of the tab, as the README promises", () => {
    render(<TeamsApp />);
    expect(screen.getByText("vtest")).toBeInTheDocument();
  });

  it("does not repeat the app name Teams already shows above the tab", () => {
    render(<TeamsApp />);
    expect(screen.queryByText("Elefant", { exact: true })).not.toBeInTheDocument();
  });

  it("preserves pasted text and draft prompt across opening and closing Settings", () => {
    render(<TeamsApp />);
    const pasteBox = screen.getByLabelText("Paste the text to review") as HTMLTextAreaElement;
    const draftBox = screen.getByLabelText("Draft a clause") as HTMLTextAreaElement;
    fireEvent.change(pasteBox, { target: { value: "Indemnity clause draft to review." } });
    fireEvent.change(draftBox, { target: { value: "Limitation of liability" } });

    fireEvent.click(screen.getByRole("button", { name: "Settings & sign in" }));
    expect(screen.getByPlaceholderText("AIza...")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Close"));
    expect((screen.getByLabelText("Paste the text to review") as HTMLTextAreaElement).value).toBe("Indemnity clause draft to review.");
    expect((screen.getByLabelText("Draft a clause") as HTMLTextAreaElement).value).toBe("Limitation of liability");
  });
});

describe("teams.html", () => {
  it("shows a loading message until the tab's script replaces it", () => {
    expect(readFileSync("teams.html", "utf8")).toMatch(/<div id="root">\s*<p[^>]*>Loading Elefant…<\/p>\s*<\/div>/);
  });
});
