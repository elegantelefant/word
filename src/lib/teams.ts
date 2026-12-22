// ABOUTME: The only Teams boundary: start the Teams JS SDK and run Elefant sign-in in a Teams popup.
// ABOUTME: Uses S256 PKCE code exchange via /api/integrations/word/exchange (with legacy token fallback while monorepo#16717 rolls out).

import { app, authentication, HostClientType } from "@microsoft/teams-js";
import { API_URL } from "@/api/client";
import { followTeamsTheme } from "./theme";

// Teams requires the popup's first page on the tab's own domain (listed in validDomains);
// this page redirects to the Elefant sign-in.
const SIGN_IN_START_PATH = "/teams-sign-in.html";
const POPUP_WIDTH = 600;
const POPUP_HEIGHT = 535;

// Microsoft's store rules ban upsell on mobile Teams (agent_docs/2026-11-17-teams-app.md).
const MOBILE_CLIENTS = new Set<string>([HostClientType.ios, HostClientType.ipados, HostClientType.android]);

export async function teamsClientType(): Promise<string> {
  return (await app.getContext()).app.host.clientType;
}

/** Upsell only where Teams names a client that is not mobile; an unknown client gets none. */
export function upsellAllowed(clientType: Promise<string>): Promise<boolean> {
  return clientType.then((type) => !MOBILE_CLIENTS.has(type), () => false);
}

/** Resolves false outside a Teams host, where app.initialize rejects. */
export function startTeams(): Promise<boolean> {
  return app.initialize().then(() => true, () => false);
}

/** The tab's light or dark follows Teams' own theme, and its changes; with no context from Teams it stays light. */
export function followTeamsTabTheme(): Promise<void> {
  return followTeamsTheme(app).catch(() => undefined);
}

export type TeamsSignInResult = { code: string } | { token: string };

export function parseSignInResult(result: string): TeamsSignInResult {
  let data: { code?: unknown; token?: unknown; error?: unknown };
  try {
    data = JSON.parse(result);
  } catch {
    throw new Error("Sign-in returned an unreadable result");
  }
  if (typeof data.code === "string" && data.code) return { code: data.code };
  // TODO(#195/monorepo#16717): remove legacy raw-token fallback once Teams PKCE callback is live in prod.
  if (typeof data.token === "string" && data.token) return { token: data.token };
  throw new Error(`Sign-in failed: ${String(data.error ?? "no code")}`);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** notifyFailure carries our {"error"} JSON, or a Teams reason such as "CancelledByUser" or "FailedToOpenWindow". */
function failureReason(reason: string): string {
  try {
    const { error } = JSON.parse(reason);
    if (typeof error === "string") return error;
  } catch {
    // Not our JSON: a reason Teams itself reported.
  }
  return reason;
}

export async function signInWithTeams(): Promise<string> {
  // The verifier belongs only to this invocation: never persist or send it through the popup.
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const result = await authentication
    .authenticate({
      url: `${window.location.origin}${SIGN_IN_START_PATH}?challenge=${challenge}`,
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
    })
    .catch((err: Error) => {
      throw new Error(`Sign-in failed: ${failureReason(err.message)}`);
    });
  const parsed = parseSignInResult(result);
  if ("token" in parsed) {
    // TODO(#195/monorepo#16717): remove legacy raw-token fallback once Teams PKCE callback is live in prod.
    return parsed.token;
  }
  const response = await fetch(`${new URL(API_URL).origin}/api/integrations/word/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: parsed.code, verifier }),
  });
  if (!response.ok) throw new Error("Could not exchange sign-in code");
  const exchanged = await response.json();
  if (typeof exchanged?.token !== "string" || !exchanged.token) {
    throw new Error("No token in exchange response");
  }
  return exchanged.token;
}
