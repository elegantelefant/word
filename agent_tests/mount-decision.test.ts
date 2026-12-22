// ABOUTME: Tests for the app-vs-landing-page mount decision.
// ABOUTME: Office.js loads unconditionally, so only info.host distinguishes hosts.

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { chooseComponent } from "@/lib/mount-decision";

vi.mock("@/App", () => ({ App: () => "word-pane" }));
vi.mock("@/OutlookApp", () => ({ OutlookApp: () => "outlook-pane" }));
vi.mock("@/components/LandingPage", () => ({ LandingPage: () => "landing-page" }));
vi.mock("@/lib/theme", () => ({ followOfficeTheme: vi.fn() }));
vi.mock("react-dom/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-dom/client")>();
  return { ...original, createRoot: vi.fn(original.createRoot) };
});

describe("entry point mount", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    const roots = vi.mocked(createRoot).mock.results;
    act(() => {
      for (const result of roots) {
        if (result.type === "return") (result.value as Root).unmount();
      }
    });
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    document.body.innerHTML = "";
  });

  const boot = async (dev: boolean, office: unknown) => {
    vi.resetModules();
    vi.stubEnv("DEV", dev);
    vi.stubGlobal("Office", office);
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => { await import("../src/main"); });
    expect(createRoot).toHaveBeenCalledOnce();
    return document.getElementById("root")!.textContent;
  };

  it("shows the landing page when the Office CDN fails in production, including Outlook", async () => {
    expect(await boot(false, undefined)).toBe("landing-page");
  });

  it("keeps the Word preview when the Office CDN fails in development", async () => {
    expect(await boot(true, undefined)).toBe("word-pane");
  });

  it.each([
    ["Word", false, "word-pane"],
    ["Outlook", false, "outlook-pane"],
    ["Outlook", true, "outlook-pane"],
    [null, false, "landing-page"],
    [null, true, "word-pane"],
  ])("mounts %s with DEV=%s as %s after Office is ready", async (host, dev, expected) => {
    let ready: (info: { host: unknown; platform: unknown }) => void;
    const office = { onReady: vi.fn((callback: typeof ready) => { ready = callback; }) };
    vi.resetModules();
    vi.stubEnv("DEV", dev);
    vi.stubGlobal("Office", office);
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => { await import("../src/main"); });
    expect(createRoot).not.toHaveBeenCalled();
    act(() => { ready({ host, platform: "PC" }); });
    expect(createRoot).toHaveBeenCalledOnce();
    expect(document.getElementById("root")!.textContent).toBe(expected);
  });

  it("mounts an accessible recovery fallback if Office.onReady stalls past 8000ms, and recovers if it fires later", async () => {
    vi.useFakeTimers();
    let ready!: (info: { host: unknown; platform: unknown }) => void;
    const office = { onReady: vi.fn((callback: typeof ready) => { ready = callback; }) };
    vi.resetModules();
    vi.stubEnv("DEV", false);
    vi.stubGlobal("Office", office);
    document.body.innerHTML = '<div id="root"></div>';

    const { OFFICE_READY_TIMEOUT_MS } = await import("../src/main");
    expect(OFFICE_READY_TIMEOUT_MS).toBe(8000);
    expect(createRoot).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(OFFICE_READY_TIMEOUT_MS); });
    expect(createRoot).toHaveBeenCalledOnce();
    const alert = document.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert!.textContent).toMatch(/Couldn't connect to Office/i);
    expect(alert!.querySelector("button")!.textContent).toBe("Reload");

    // Late Office.onReady recovers on the same root without calling createRoot again.
    act(() => { ready({ host: "Word", platform: "PC" }); });
    expect(createRoot).toHaveBeenCalledOnce();
    expect(document.getElementById("root")!.textContent).toBe("word-pane");
  });

  it("shows an offline error state instead of LandingPage when Office.js is missing inside an Office iframe", async () => {
    vi.resetModules();
    vi.stubEnv("DEV", false);
    vi.stubGlobal("Office", undefined);
    const topDescriptor = Object.getOwnPropertyDescriptor(window, "top");
    Object.defineProperty(window, "top", { configurable: true, value: {} });
    try {
      document.body.innerHTML = '<div id="root"></div>';
      await act(async () => { await import("../src/main"); });
      expect(createRoot).toHaveBeenCalledOnce();
      const alert = document.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(alert!.textContent).toMatch(/offline/i);
      expect(document.getElementById("root")!.textContent).not.toBe("landing-page");
    } finally {
      if (topDescriptor) Object.defineProperty(window, "top", topDescriptor);
    }
  });
});

describe("chooseComponent", () => {
  it("renders the app inside a real Office host", () => {
    expect(chooseComponent("Word", false)).toBe("app");
  });

  it("renders the landing page in a browser tab", () => {
    // Office.js fires onReady outside Office too, with host null — this is the
    // case the earlier `typeof Office !== "undefined"` check missed entirely.
    expect(chooseComponent(null, false)).toBe("landing");
  });

  it("renders the app in dev even without a host", () => {
    expect(chooseComponent(null, true)).toBe("app");
  });

  it("prefers a real host over the dev flag", () => {
    expect(chooseComponent("Word", true)).toBe("app");
  });

  it("renders the Outlook pane inside Outlook", () => {
    expect(chooseComponent("Outlook", false)).toBe("outlook");
  });

  it("treats an undefined host as no host", () => {
    expect(chooseComponent(undefined, false)).toBe("landing");
  });
});
