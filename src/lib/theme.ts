// ABOUTME: Sets the pane light or dark from its host's own theme: Office's in Word and Outlook, Teams' in the Teams tab.
// ABOUTME: Dark is the `dark` class on <html>, which tokens.css and Tailwind's dark: variant read; with no host theme the pane stays light.

const DARK_CLASS = "dark";
// Office's body backgrounds: White and Colorful are near #FFFFFF; Black and Dark Gray are well below mid-grey.
const DARK_BELOW_LUMINANCE = 0.5;
const TEAMS_LIGHT_THEME = "default";
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

interface OfficeTheme { bodyBackgroundColor?: string }

type ThemeHandler = (event: { officeTheme?: OfficeTheme }) => void;

interface OfficeHost {
  EventType?: { OfficeThemeChanged?: string };
  context?: {
    officeTheme?: OfficeTheme;
    document?: { addHandlerAsync(type: string, handler: ThemeHandler): void };
    mailbox?: { addHandlerAsync(type: string, handler: ThemeHandler): void };
  };
}

interface TeamsApp {
  getContext(): Promise<{ app: { theme: string } }>;
  registerOnThemeChangeHandler(handler: (theme: string) => void): void;
}

function setDark(dark: boolean): void {
  document.documentElement.classList.toggle(DARK_CLASS, dark);
}

/** Rec. 709 luma of a #RRGGBB colour, 0 (black) to 1 (white). */
function luminance(hex: string): number {
  const channel = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function setFromOffice(theme: OfficeTheme | null | undefined): void {
  const color = theme?.bodyBackgroundColor;
  if (typeof color !== "string" || !HEX_COLOR.test(color)) return;
  setDark(luminance(color) < DARK_BELOW_LUMINANCE);
}

/** Office's theme, never the computer's: a dark pane inside a light Word is a visible fault. */
export function followOfficeTheme(office: OfficeHost): void {
  try {
    const theme = office?.context?.officeTheme;
    if (!theme) return;
    setFromOffice(theme);
    const changed = office?.EventType?.OfficeThemeChanged;
    const target = office.context?.document ?? office.context?.mailbox;
    if (!changed || !target) return;
    target.addHandlerAsync(changed, (event) => {
      try {
        setFromOffice(event?.officeTheme);
      } catch {
        // Ignore malformed theme change events.
      }
    });
  } catch {
    // Word raises no theme event, and office.js may throw or expose malformed theme data; never block mount.
  }
}

export async function followTeamsTheme(teams: TeamsApp): Promise<void> {
  setDark((await teams.getContext()).app.theme !== TEAMS_LIGHT_THEME);
  teams.registerOnThemeChangeHandler((theme) => setDark(theme !== TEAMS_LIGHT_THEME));
}
