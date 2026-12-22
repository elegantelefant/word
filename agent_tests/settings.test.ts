// ABOUTME: Tests for settings store — load, save, sessionStorage BYOK isolation, and legacy scrubbing.
// ABOUTME: Verifies BYOK apiKey stays out of localStorage while model preference persists safely.

import { describe, it, expect, beforeEach } from "vitest";
import { clearApiKey, loadSettings, saveSettings, type Settings } from "@/store/settings";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearApiKey();
});

describe("settings store", () => {
  it("returns defaults when storage is empty", () => {
    const settings = loadSettings();
    expect(settings.apiKey).toBe("");
    expect(settings.model).toBe("gemini-4-hydrogen");
  });

  it("persists apiKey in sessionStorage and model in localStorage without writing apiKey to localStorage", () => {
    const settings: Settings = { apiKey: "sk-test", model: "gemini-3.8-flash" };
    saveSettings(settings);

    const loaded = loadSettings();
    expect(loaded.apiKey).toBe("sk-test");
    expect(loaded.model).toBe("gemini-3.8-flash");
    expect(localStorage.getItem("elefant_settings")).not.toContain("sk-test");
    expect(JSON.parse(localStorage.getItem("elefant_settings") ?? "{}")).toEqual({ model: "gemini-3.8-flash" });
  });

  it("scrubs any legacy apiKey left in localStorage on load while keeping model", () => {
    localStorage.setItem("elefant_settings", JSON.stringify({ apiKey: "legacy-leaked-key", model: "gemini-3.8-flash" }));
    const settings = loadSettings();
    expect(settings.apiKey).toBe("");
    expect(settings.model).toBe("gemini-3.8-flash");
    expect(localStorage.getItem("elefant_settings")).not.toContain("legacy-leaked-key");
    expect(JSON.parse(localStorage.getItem("elefant_settings") ?? "{}")).toEqual({ model: "gemini-3.8-flash" });
  });

  it("scrubs any legacy apiKey in localStorage on save", () => {
    localStorage.setItem("elefant_settings", JSON.stringify({ apiKey: "legacy-key", model: "gemini-3.8-flash" }));
    saveSettings({ apiKey: "fresh-session-key", model: "gemini-3.8-flash" });
    expect(localStorage.getItem("elefant_settings")).not.toContain("legacy-key");
    expect(localStorage.getItem("elefant_settings")).not.toContain("fresh-session-key");
    expect(loadSettings()).toEqual({ apiKey: "fresh-session-key", model: "gemini-3.8-flash" });
  });

  it("clearApiKey wipes apiKey from sessionStorage and legacy localStorage while keeping model", () => {
    saveSettings({ apiKey: "sk-secret", model: "gemini-3.8-flash" });
    localStorage.setItem("elefant_settings", JSON.stringify({ apiKey: "legacy-secret", model: "gemini-3.8-flash" }));

    clearApiKey();

    expect(loadSettings()).toEqual({ apiKey: "", model: "gemini-3.8-flash" });
    expect(localStorage.getItem("elefant_settings")).not.toContain("legacy-secret");
  });

  it("handles corrupt localStorage gracefully", () => {
    localStorage.setItem("elefant_settings", "not json");
    const settings = loadSettings();
    expect(settings.apiKey).toBe("");
    expect(settings.model).toBe("gemini-4-hydrogen");
  });

  it("fills missing fields with defaults", () => {
    localStorage.setItem("elefant_settings", JSON.stringify({ model: "gemini-3.8-flash" }));
    const settings = loadSettings();
    expect(settings.apiKey).toBe("");
    expect(settings.model).toBe("gemini-3.8-flash");
  });
});

describe("saved model Google no longer serves", () => {
  it("loads the default instead of a model that is not in the picker (#71)", () => {
    localStorage.setItem("elefant_settings", JSON.stringify({ model: "gemini-2.5-flash" }));
    expect(loadSettings().model).toBe("gemini-4-hydrogen");
  });
});
