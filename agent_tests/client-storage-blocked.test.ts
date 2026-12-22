// ABOUTME: Tests storage-blocked crash prevention when localStorage throws (Safari ITP, Firefox ETP, Private Mode).
// ABOUTME: Verifies saveToken, saveSettings, acknowledgeGoogleKey, and addToLocalHistory fall back cleanly in memory.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

function blockLocalStorageSetItem(error = new DOMException("Storage blocked", "SecurityError")) {
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw error;
  });
}

function blockAllLocalStorage(error = new DOMException("Storage blocked", "SecurityError")) {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw error;
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw error;
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw error;
  });
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe("storage-blocked fallback", () => {
  it("keeps auth token in memory when localStorage.setItem throws and clears it cleanly", async () => {
    blockLocalStorageSetItem();
    const { saveToken, getSavedToken, clearToken } = await import("@/api/client");

    expect(() => saveToken("session-jwt")).not.toThrow();
    expect(getSavedToken()).toBe("session-jwt");

    expect(() => saveToken("renewed-jwt")).not.toThrow();
    expect(getSavedToken()).toBe("renewed-jwt");

    expect(() => clearToken()).not.toThrow();
    expect(getSavedToken()).toBeNull();
  });

  it("keeps auth token working when every localStorage method throws", async () => {
    blockAllLocalStorage();
    const { saveToken, getSavedToken, clearToken, invalidateAuth } = await import("@/api/client");

    expect(() => saveToken("private-jwt")).not.toThrow();
    expect(getSavedToken()).toBe("private-jwt");

    expect(() => invalidateAuth("stale-jwt")).not.toThrow();
    expect(getSavedToken()).toBe("private-jwt");

    expect(() => invalidateAuth("private-jwt")).not.toThrow();
    expect(getSavedToken()).toBeNull();

    expect(() => clearToken()).not.toThrow();
  });

  it("keeps BYOK settings and Google acknowledgement in memory when localStorage.setItem throws", async () => {
    blockLocalStorageSetItem(new DOMException("Quota exceeded", "QuotaExceededError"));
    const {
      saveSettings,
      loadSettings,
      acknowledgeGoogleKey,
      hasGoogleAcknowledgement,
    } = await import("@/store/settings");

    expect(() => saveSettings({ apiKey: "AIza-session-key", model: "gemini-3.8-flash" })).not.toThrow();
    expect(loadSettings()).toEqual({ apiKey: "AIza-session-key", model: "gemini-3.8-flash" });

    expect(hasGoogleAcknowledgement("abc123")).toBe(false);
    expect(() => acknowledgeGoogleKey("abc123")).not.toThrow();
    expect(hasGoogleAcknowledgement("abc123")).toBe(true);
  });

  it("normalizes unlisted models even from in-memory settings fallback", async () => {
    blockAllLocalStorage();
    const { saveSettings, loadSettings } = await import("@/store/settings");

    saveSettings({ apiKey: "AIza-key", model: "gemini-2.5-flash" });
    expect(loadSettings()).toEqual({ apiKey: "AIza-key", model: "gemini-4-hydrogen" });
  });

  it("keeps local review history in memory and caps at 50 items when localStorage.setItem throws", async () => {
    blockLocalStorageSetItem();
    const { addToLocalHistory, getLocalHistory } = await import("@/lib/history");

    expect(() => addToLocalHistory({ type: "review", summary: "First review" })).not.toThrow();
    expect(() => addToLocalHistory({ type: "review", summary: "Second review" })).not.toThrow();

    const items = getLocalHistory();
    expect(items).toHaveLength(2);
    expect(items[0]!.summary).toBe("Second review");
    expect(items[1]!.summary).toBe("First review");

    for (let i = 0; i < 55; i++) {
      expect(() => addToLocalHistory({ type: "review", summary: `Review ${i}` })).not.toThrow();
    }
    expect(getLocalHistory()).toHaveLength(50);
  });

  it("clears in-memory BYOK apiKey and local history cleanly even when all storage throws", async () => {
    blockAllLocalStorage();
    const { saveSettings, loadSettings, clearApiKey } = await import("@/store/settings");
    const { addToLocalHistory, getLocalHistory, clearLocalHistory } = await import("@/lib/history");

    saveSettings({ apiKey: "AIza-mem-key", model: "gemini-3.8-flash" });
    expect(loadSettings()).toEqual({ apiKey: "AIza-mem-key", model: "gemini-3.8-flash" });
    expect(() => clearApiKey()).not.toThrow();
    expect(loadSettings()).toEqual({ apiKey: "", model: "gemini-3.8-flash" });

    addToLocalHistory({ type: "review", summary: "In-memory item" });
    expect(getLocalHistory()).toHaveLength(1);
    expect(() => clearLocalHistory()).not.toThrow();
    expect(getLocalHistory()).toEqual([]);
  });
});
