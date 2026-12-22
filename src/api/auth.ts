// ABOUTME: Auth module — opens Office dialog (or a host's registered popup, e.g. Teams) for Elefant login.
// ABOUTME: Uses BetterAuth flow via popup (Office.context.ui.displayDialogAsync); keeps the JWT in localStorage.

import { isOfficeReady } from "@/lib/office";
import { isMailboxReady } from "@/lib/mailbox";
import { API_URL, saveToken } from "./client";
// Preserve the auth API while the HTTP client owns session invalidation without host dependencies.
export { getSavedToken, saveToken, clearToken, invalidateAuth, onAuthExpired } from "./client";

// Office requires a dialog's first page on the pane's own domain; this page redirects to the web app's
// sign-in, which returns to the pane domain with a code bound to the Office dialog verifier.
const DIALOG_START_PATH = "/sign-in.html";

/** The shared hook owns this banner's lifetime in Word, Outlook and Teams. */
export function showReauthPrompt(
  signIn: () => Promise<void>,
  expired: boolean,
  onDismiss?: () => void,
): () => void {
  const banner = document.createElement("div");
  banner.setAttribute("role", "status");
  banner.className = "fixed inset-x-0 top-0 z-50 flex flex-wrap items-center gap-2 border-b border-border bg-card p-3 text-xs text-foreground shadow-sm";
  const message = document.createElement("span");
  message.className = "flex-1";
  message.textContent = expired
    ? "Your Elefant session has expired. Sign in again to continue. Or dismiss to use your own Gemini key."
    : "Your Elefant session is ending. Sign in again to keep using your account.";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Sign in again";
  button.className = "rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50";
  const dismissButton = document.createElement("button");
  dismissButton.type = "button";
  dismissButton.textContent = "Dismiss";
  dismissButton.className = "rounded-md border border-border bg-card px-2.5 py-2 text-xs font-medium text-foreground hover:bg-muted";
  let active = true;
  const cleanup = () => {
    if (!active) return;
    active = false;
    button.onclick = null;
    dismissButton.onclick = null;
    banner.remove();
  };
  button.onclick = () => {
    button.disabled = true;
    // Invoke immediately in the click handler so host popup permissions keep the user gesture.
    void signIn().catch(() => {
      if (active) message.textContent = "Sign-in didn't finish. Click Sign in again to try again.";
    }).finally(() => {
      if (active) button.disabled = false;
    });
  };
  dismissButton.onclick = () => {
    cleanup();
    onDismiss?.();
  };
  banner.append(message, button, dismissButton);
  document.body.append(banner);
  return cleanup;
}

/** Reads the JWT expiry as epoch milliseconds; this does not verify its signature. */
export function tokenExpiresAt(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    return typeof exp === "number" && Number.isFinite(exp * 1000)
      ? exp * 1000
      : null;
  } catch {
    return null;
  }
}

// A host whose sign-in popup may only open from a user's click (Teams: lib/teams.ts) registers it
// here, so the Word pane never loads that host's SDK. Every host reauthenticates from a click.
let clickOnlySignIn: (() => Promise<string>) | null = null;

export function setClickOnlySignIn(signIn: (() => Promise<string>) | null): void {
  clickOnlySignIn = signIn;
}

export function signInNeedsClick(): boolean {
  return clickOnlySignIn !== null;
}

/**
 * Opens the Elefant login page in an Office dialog.
 * The dialog posts a bound code from the pane domain; the pane exchanges it for a token.
 * Without Office's dialog API it fails at once: every sign-in must be bound to a dialog verifier.
 * A host that registered a click-only sign-in (Teams) uses that instead.
 */
export function openLoginDialog(): Promise<string> {
  if (clickOnlySignIn) {
    return clickOnlySignIn().then((token) => {
      saveToken(token);
      return token;
    });
  }
  if ((isOfficeReady() || isMailboxReady()) && Office.context?.ui?.displayDialogAsync) {
    return openOfficeDialog();
  }
  return Promise.reject(new Error("Failed to open login dialog"));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function openOfficeDialog(): Promise<string> {
  // The verifier belongs only to this invocation: never persist or send it through the dialog.
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const url = `${window.location.origin}${DIALOG_START_PATH}?challenge=${challenge}`;
  return new Promise((resolve, reject) => {
    Office.context.ui.displayDialogAsync(
      url,
      { height: 60, width: 30, promptBeforeOpen: false },
      (result: { status: string; value: { addEventHandler: (type: string, handler: (arg: { message?: string; origin?: string; error?: number }) => void) => void; close: () => void }; error?: { message: string } }) => {
        if (result.status !== "succeeded") {
          reject(new Error(result.error?.message ?? "Failed to open login dialog"));
          return;
        }
        const dialog = result.value;
        let handled = false;
        dialog.addEventHandler(
          "DialogMessageReceived" as string,
          async (arg: { message?: string; origin?: string }) => {
            if (handled) return;
            handled = true;
            // The completion page posts once. Close on errors too, and ignore the close event
            // while the exchange is pending so it cannot reject a successful sign-in.
            dialog.close();
            // Clients without DialogOrigin 1.1 send no origin; a present origin must be the pane's.
            const originUnavailable = arg.origin === undefined && !Office.context.requirements.isSetSupported("DialogOrigin", "1.1");
            if (arg.origin !== window.location.origin && !originUnavailable) {
              reject(new Error("Dialog message from an unexpected origin"));
              return;
            }
            let data;
            try {
              data = JSON.parse(arg.message ?? "");
            } catch {
              reject(new Error("Invalid dialog response"));
              return;
            }
            if (typeof data?.error === "string" && data.error) {
              reject(new Error(data.error));
              return;
            }
            if (typeof data?.code !== "string" || !data.code) {
              reject(new Error("No code in dialog response"));
              return;
            }
            try {
              const response = await fetch(`${new URL(API_URL).origin}/api/integrations/word/exchange`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code: data.code, verifier }),
              });
              if (!response.ok) throw new Error("Could not exchange sign-in code");
              const exchanged = await response.json();
              if (typeof exchanged?.token !== "string" || !exchanged.token) {
                throw new Error("No token in exchange response");
              }
              saveToken(exchanged.token);
              resolve(exchanged.token);
            } catch (error) {
              reject(error);
            }
          },
        );
        dialog.addEventHandler("DialogEventReceived" as string, () => {
          if (handled) return;
          handled = true;
          reject(new Error("Login dialog was closed"));
        });
      },
    );
  });
}
