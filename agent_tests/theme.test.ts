// ABOUTME: The pane's light or dark theme follows its host: Office's theme in Word and Outlook, Teams' in the Teams tab.
// ABOUTME: Office and Teams are plain stubs shaped like their SDKs; the computer's own setting is never read.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { app } from "@microsoft/teams-js";
import { followOfficeTheme, followTeamsTheme } from "@/lib/theme";
import { followTeamsTabTheme } from "@/lib/teams";

vi.mock("@microsoft/teams-js", () => ({
  app: { getContext: vi.fn(), registerOnThemeChangeHandler: vi.fn() },
  authentication: {},
  HostClientType: { ios: "ios", ipados: "ipados", android: "android" },
}));

const isDark = () => document.documentElement.classList.contains("dark");

// Office's own body colours: White, then Black and Dark Gray.
const LIGHT_OFFICE = { bodyBackgroundColor: "#FFFFFF" };
const DARK_OFFICE = { bodyBackgroundColor: "#262626" };
const DARK_GRAY_OFFICE = { bodyBackgroundColor: "#444444" };

type ThemeHandler = (event: { officeTheme: { bodyBackgroundColor: string } }) => void;

/** An Office host; `onTheme` receives the theme-change handler, and without it addHandlerAsync throws, as Word's office.js does. */
function office(officeTheme: { bodyBackgroundColor: string } | undefined, onTheme?: (handler: ThemeHandler) => void) {
  return {
    EventType: { OfficeThemeChanged: "officeThemeChanged" },
    context: {
      officeTheme,
      document: {
        addHandlerAsync(_type: string, handler: ThemeHandler) {
          if (!onTheme) throw new Error("Sys.ArgumentException: the event type is not supported");
          onTheme(handler);
        },
      },
    },
  };
}

function teams(theme: string) {
  let changed: (theme: string) => void = () => {};
  return {
    app: {
      getContext: async () => ({ app: { theme } }),
      registerOnThemeChangeHandler: (handler: (theme: string) => void) => { changed = handler; },
    },
    change: (next: string) => changed(next),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  document.documentElement.classList.remove("dark");
  // A computer set to dark: the pane must ignore it.
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: () => {} })) as unknown as typeof window.matchMedia;
});

describe("inside Word and Outlook", () => {
  it("is light under Office's White theme, whatever the computer says", () => {
    followOfficeTheme(office(LIGHT_OFFICE));
    expect(isDark()).toBe(false);
  });

  it("is dark under Office's Black theme", () => {
    followOfficeTheme(office(DARK_OFFICE));
    expect(isDark()).toBe(true);
  });

  it("is dark under Office's Dark Gray theme", () => {
    followOfficeTheme(office(DARK_GRAY_OFFICE));
    expect(isDark()).toBe(true);
  });

  it("follows Office to dark and back when the host raises the theme-change event", () => {
    let changed: ThemeHandler = () => {};
    followOfficeTheme(office(LIGHT_OFFICE, (handler) => { changed = handler; }));
    changed({ officeTheme: DARK_OFFICE });
    expect(isDark()).toBe(true);
    changed({ officeTheme: LIGHT_OFFICE });
    expect(isDark()).toBe(false);
  });

  it("keeps the theme read at start where the host has no theme-change event", () => {
    expect(() => followOfficeTheme(office(DARK_OFFICE))).not.toThrow();
    expect(isDark()).toBe(true);
  });

  it("stays light where Office reports no theme, as in a browser tab", () => {
    followOfficeTheme(office(undefined));
    expect(isDark()).toBe(false);
  });

  it("never reads the computer's setting", () => {
    followOfficeTheme(office(LIGHT_OFFICE));
    expect(window.matchMedia).not.toHaveBeenCalled();
  });

  it.each(["", "#fff", "rgb(0,0,0)", "#zzzzzz", undefined as unknown as string])(
    "ignores malformed bodyBackgroundColor %j without throwing",
    (bodyBackgroundColor) => {
      expect(() => followOfficeTheme(office({ bodyBackgroundColor }))).not.toThrow();
      expect(isDark()).toBe(false);
    },
  );

  it("ignores malformed theme change events after a valid dark theme", () => {
    let changed: ThemeHandler = () => {};
    followOfficeTheme(office(DARK_OFFICE, (handler) => { changed = handler; }));
    expect(isDark()).toBe(true);
    expect(() => changed({ officeTheme: { bodyBackgroundColor: "not-a-hex" } })).not.toThrow();
    expect(isDark()).toBe(true);
  });

  it("never throws when Office.context is missing or throws", () => {
    expect(() => followOfficeTheme({} as never)).not.toThrow();
    const throwingHost = {
      get context() { throw new Error("Office theme unavailable"); },
    };
    expect(() => followOfficeTheme(throwingHost as never)).not.toThrow();
    expect(isDark()).toBe(false);
  });
});

describe("inside the Teams tab", () => {
  it.each(["rejects", "throws"])("stays light and resolves when Teams getContext %s", async (failure) => {
    if (failure === "rejects") {
      vi.mocked(app.getContext).mockRejectedValueOnce(new Error("Teams context unavailable"));
    } else {
      vi.mocked(app.getContext).mockImplementationOnce(() => { throw new Error("Teams context unavailable"); });
    }

    await expect(followTeamsTabTheme()).resolves.toBeUndefined();
    expect(app.getContext).toHaveBeenCalledOnce();
    expect(isDark()).toBe(false);
    expect(app.registerOnThemeChangeHandler).not.toHaveBeenCalled();
    expect(window.matchMedia).not.toHaveBeenCalled();
  });

  it("is dark under Teams' dark theme", async () => {
    await followTeamsTheme(teams("dark").app);
    expect(isDark()).toBe(true);
  });

  it("is dark under Teams' high-contrast theme", async () => {
    await followTeamsTheme(teams("contrast").app);
    expect(isDark()).toBe(true);
  });

  it("is light under Teams' default theme, whatever the computer says, and follows a change to dark", async () => {
    const host = teams("default");
    await followTeamsTheme(host.app);
    expect(isDark()).toBe(false);
    host.change("dark");
    expect(isDark()).toBe(true);
  });
});
