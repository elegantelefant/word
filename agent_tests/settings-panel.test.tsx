// ABOUTME: Tests for SettingsPanel component rendering and interactions.
// ABOUTME: Verifies Gemini settings, API-key data-use copy, and sign-in behavior.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { UpsellContext } from "@/store/upsell";
import { SettingsPanel } from "@/components/SettingsPanel";
import { SettingsContext, type SettingsContextValue } from "@/store/settings";
import { AuthContext, type AuthContextValue } from "@/store/auth";
import { AUTH_INITIAL } from "@/store/auth";
import { HostContext, WORD_HOST } from "@/store/host";
import { setClickOnlySignIn, saveToken, clearToken } from "@/api/auth";
import { addToLocalHistory, clearLocalHistory, getLocalHistory } from "@/lib/history";

const noop = () => {};
const noopAsync = async () => {};

function renderSettings(
  settingsOverrides: Partial<SettingsContextValue> = {},
  authOverrides: Partial<AuthContextValue> = {},
  hostName = "Word",
) {
  setClickOnlySignIn(hostName === "Teams" ? async () => "token" : null);
  const settings: SettingsContextValue = {
    settings: { apiKey: "", model: "gemini-4-hydrogen" },
    updateSettings: vi.fn(),
    ...settingsOverrides,
  };

  const auth: AuthContextValue = {
    ...AUTH_INITIAL,
    login: noopAsync,
    logout: noop,
    ...authOverrides,
  };

  return {
    ...render(
      <SettingsContext value={settings}>
        <AuthContext value={auth}>
          <HostContext value={{ ...WORD_HOST, noun: hostName === "Outlook" ? "message" : "document" }}>
            <SettingsPanel onClose={noop} />
          </HostContext>
        </AuthContext>
      </SettingsContext>,
    ),
    settings,
    auth,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
  clearLocalHistory();
  setClickOnlySignIn(null);
});
afterEach(() => {
  clearToken();
  clearLocalHistory();
  setClickOnlySignIn(null);
});

describe("SettingsPanel", () => {
  it.each([
    ["Word", "document content"], ["Outlook", "message content"], ["Teams", "pasted text and draft prompts"],
  ])("uses %s labels for external links and data-use copy", (name, content) => {
    renderSettings({}, {}, name);
    for (const linkName of ["Google AI Studio", "Gemini API terms"]) {
      const link = screen.getByRole("link", { name: new RegExp(`^${linkName}`) });
      expect(within(link).getByRole("img", { name: `Opens outside ${name}` })).toBeInTheDocument();
    }
    expect(screen.getByText((_, element) => element?.tagName === "P" && element.textContent?.includes(`your API key and ${content} are sent to Google Gemini.`) === true)).toBeInTheDocument();
  });
  it("renders settings header with close button", () => {
    renderSettings();
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(screen.getByLabelText("Close")).toBeInTheDocument();
  });

  it("shows Gemini models in the model picker", () => {
    renderSettings();
    const select = screen.getByRole("combobox");
    const options = [...select.querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toEqual(["Gemini 4 Hydrogen", "Gemini 3.8 Flash", "Gemini 3.5 Flash-Lite"]);
  });

  it("shows API key input for free tier", () => {
    renderSettings();
    expect(screen.getByPlaceholderText("AIza...")).toBeInTheDocument();
  });

  it("names the API key field and the model picker by their visible headings", () => {
    renderSettings();
    expect(screen.getByLabelText("API Key (BYOK)")).toHaveAttribute("placeholder", "AIza...");
    expect(screen.getByRole("combobox", { name: "Model" })).toBeInTheDocument();
  });

  it("underlines its inline links at rest (WCAG 1.4.1)", () => {
    renderSettings();
    for (const name of ["Google AI Studio", "Gemini API terms"]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${name}`) })).toHaveClass("underline");
    }
  });

  it("links to Google AI Studio", () => {
    renderSettings();
    const link = screen.getByText("Google AI Studio");
    expect(link).toBeInTheDocument();
    expect(link.getAttribute("href")).toBe("https://aistudio.google.com/apikey");
  });

  it("warns that Google uses prompts sent with unpaid keys, linking the terms", () => {
    renderSettings();
    expect(screen.getByText(/Google uses prompts and responses sent with unpaid keys to improve its products, and human reviewers may read them/)).toBeInTheDocument();
    expect(screen.getByText("Gemini API terms").getAttribute("href")).toBe("https://ai.google.dev/gemini-api/terms");
  });

  it("explains where the API key and document content are sent", () => {
    renderSettings();

    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent?.includes(
            "Stored in this browser. When you review or draft for free, your API key and document content are sent to Google Gemini.",
          ) === true,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/never sent to Elefant/i),
    ).not.toBeInTheDocument();
  });

  it("calls updateSettings when model changes", () => {
    const { settings } = renderSettings();
    const select = screen.getByRole("combobox");

    fireEvent.change(select, { target: { value: "gemini-3.8-flash" } });

    expect(settings.updateSettings).toHaveBeenCalledWith({ model: "gemini-3.8-flash" });
  });

  it("calls updateSettings when API key changes", () => {
    const { settings } = renderSettings();
    const input = screen.getByPlaceholderText("AIza...");

    fireEvent.change(input, { target: { value: "AIzaSyTest123" } });

    expect(settings.updateSettings).toHaveBeenCalledWith({ apiKey: "AIzaSyTest123" });
  });

  it("shows sign-in button for free tier", () => {
    renderSettings();
    expect(screen.getByText("Sign in to Elefant")).toBeInTheDocument();
  });

  it("gives a signed-in Lite user the Account section and no plans pitch (owner, 17 Nov: Lite uses Elefant)", () => {
    renderSettings({}, {
      tier: "paid",
      token: "lite-token",
      user: { user: { id: "u1", email: "lee@example.com", name: "Lee" }, org: null, entitlements: { plan: "lite" } } as never,
    });
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByText("Sign in to Elefant")).toBeNull();
    expect(screen.queryByRole("link", { name: /plans/i })).toBeNull();
  });

  it("says sign-in did not finish when the dialog fails (#72)", async () => {
    renderSettings({}, { login: () => Promise.reject(new Error("No token in dialog response")) });

    fireEvent.click(screen.getByText("Sign in to Elefant"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in didn't finish. Try again.");
  });

  it("says why the account could not be loaded (#87)", () => {
    renderSettings({}, { error: "Couldn't load your Elefant account. Check your connection and try again." });

    expect(screen.getByRole("status")).toHaveTextContent("Couldn't load your Elefant account. Check your connection and try again.");
  });

  it("shows no account error line when the account loaded (#87)", () => {
    renderSettings();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("retries with the saved token from the account error (#87)", () => {
    saveToken("saved-token");
    const login = vi.fn(async () => {});
    renderSettings({}, { error: "Couldn't load your Elefant account. Check your connection and try again.", login });

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(login).toHaveBeenCalledWith("saved-token");
  });

  it("shows account info (name, email, org, plan pill, Manage plan) and sign-out for paid tier", () => {
    renderSettings({}, {
      tier: "paid",
      token: "tok-123",
      user: {
        user: { id: "u1", email: "test@acme.com", name: "Jane Doe" },
        org: { id: "o1", name: "Acme Corp", slug: "acme", accountType: "commercial" },
        entitlements: { plan: "pro" },
      } as never,
    });

    expect(screen.getByText("Jane Doe")).toBeInTheDocument();
    expect(screen.getByText("test@acme.com")).toBeInTheDocument();
    expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("Pro")).toBeInTheDocument();
    const managePlan = screen.getByRole("link", { name: /^Manage plan/ });
    expect(managePlan).toHaveAttribute("href", "https://elefant.legal/billing");
    expect(managePlan).toHaveAttribute("target", "_blank");
    expect(managePlan).toHaveClass("underline");
    expect(screen.getByText("Sign out")).toBeInTheDocument();
    // Should NOT show API key input or model picker for paid users
    expect(screen.queryByPlaceholderText("AIza...")).not.toBeInTheDocument();
  });

  it("hides Manage plan link when upsell is disabled (Teams mobile)", () => {
    render(
      <UpsellContext value={false}>
        <SettingsContext value={{ settings: { apiKey: "", model: "gemini-4-hydrogen" }, updateSettings: vi.fn() }}>
          <AuthContext value={{
            ...AUTH_INITIAL,
            tier: "paid",
            token: "tok-123",
            user: {
              user: { id: "u1", email: "test@acme.com", name: "Jane Doe" },
              org: null,
              entitlements: { plan: "pro" },
            } as never,
            login: noopAsync,
            logout: noop,
          }}>
            <SettingsPanel onClose={noop} />
          </AuthContext>
        </SettingsContext>
      </UpsellContext>,
    );

    expect(screen.getByText("test@acme.com")).toBeInTheDocument();
    expect(screen.getByText("Pro")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Manage plan/i })).not.toBeInTheDocument();
  });

  it("removes the BYOK API key when Remove API key is clicked (#195)", () => {
    const updateSettings = vi.fn();
    renderSettings({ settings: { apiKey: "AIzaSySecret", model: "gemini-4-hydrogen" }, updateSettings });

    const removeBtn = screen.getByRole("button", { name: "Remove API key" });
    expect(removeBtn).toBeEnabled();
    fireEvent.click(removeBtn);

    expect(updateSettings).toHaveBeenCalledWith({ apiKey: "" });
    expect(screen.getByRole("status")).toHaveTextContent("API key removed.");
  });

  it("disables Remove API key when no API key is configured", () => {
    renderSettings({ settings: { apiKey: "", model: "gemini-4-hydrogen" } });
    expect(screen.getByRole("button", { name: "Remove API key" })).toBeDisabled();
  });

  it("clears local review history when Clear local history is clicked (#195)", () => {
    addToLocalHistory({ type: "review", summary: "Confidential NDA" });
    expect(getLocalHistory()).toHaveLength(1);

    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Clear local history" }));

    expect(getLocalHistory()).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent("Local history cleared.");
  });

  it.each([null, undefined])("shows paid account settings without an organisation (%s)", (org) => {
    renderSettings({}, {
      tier: "paid",
      token: "tok-123",
      user: {
        user: { id: "u1", email: "test@acme.com", name: "Jane Doe" },
        org,
      },
    });

    expect(screen.getByText("Jane Doe")).toBeInTheDocument();
    expect(screen.getByText("Sign out")).toBeInTheDocument();
  });

  it("calls onClose when close button clicked", () => {
    const onClose = vi.fn();

    render(
      <SettingsContext value={{ settings: { apiKey: "", model: "gemini-4-hydrogen" }, updateSettings: noop }}>
        <AuthContext value={{ ...AUTH_INITIAL, login: noopAsync, logout: noop }}>
          <SettingsPanel onClose={onClose} />
        </AuthContext>
      </SettingsContext>,
    );

    fireEvent.click(screen.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("Teams Store rules", () => {
  it.each(["Google AI Studio", "Gemini API terms"])("marks the %s link as leaving the app with the pop-out icon", (name) => {
    renderSettings({}, {}, "Teams");
    const link = screen.getByRole("link", { name: new RegExp(`^${name}`) });
    expect(within(link).getByRole("img", { name: "Opens outside Teams" })).toBeInTheDocument();
  });

  it("does not say signing in unlocks more features where upsell is off", () => {
    render(
      <UpsellContext value={false}>
        <SettingsContext value={{ settings: { apiKey: "", model: "gemini-4-hydrogen" }, updateSettings: vi.fn() }}>
          <AuthContext value={{ ...AUTH_INITIAL, login: noopAsync, logout: noop }}>
            <SettingsPanel onClose={noop} />
          </AuthContext>
        </SettingsContext>
      </UpsellContext>,
    );
    expect(screen.queryByText(/Sign in for full features/)).not.toBeInTheDocument();
  });
});

describe("privacy policy and terms (#94)", () => {
  const LINKS = [
    ["Privacy policy", "https://elefant.legal/privacy-policy"],
    ["Terms", "https://elefant.legal/terms-and-condition"],
  ] as const;

  it.each(["free", "paid"] as const)("links both from Settings on the %s tier, opening in a new tab", (tier) => {
    renderSettings({}, tier === "paid" ? { tier, token: "tok" } : {});
    for (const [name, href] of LINKS) {
      const link = screen.getByRole("link", { name: new RegExp(`^${name}`) });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("marks each policy link with the pop-out icon other external links use", () => {
    renderSettings();
    for (const [name] of LINKS) {
      expect(screen.getByRole("link", { name: new RegExp(`^${name}`) }).querySelector("svg")).not.toBeNull();
    }
  });

  it("links both from the README's privacy section", async () => {
    const { readFileSync } = await import("node:fs");
    const readme = readFileSync("README.md", "utf8");
    const privacy = readme.slice(readme.indexOf("## Privacy and data handling"));
    for (const [, href] of LINKS) expect(privacy).toContain(href);
  });
});
