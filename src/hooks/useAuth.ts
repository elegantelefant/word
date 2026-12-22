// ABOUTME: Auth hook — manages login, logout, session expiry, and tier detection.
// ABOUTME: On mount, checks for saved token and loads user profile if found.

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { AuthContextValue, AuthState } from "@/store/auth";
import { AUTH_INITIAL } from "@/store/auth";
import type { MeResponse, Tier } from "@/types/api";
import { getMe } from "@/api/account";
import { ApiError } from "@/api/client";
import { getSavedToken, clearToken, openLoginDialog, saveToken, tokenExpiresAt, onAuthExpired, showReauthPrompt } from "@/api/auth";
import { clearApiKey } from "@/store/settings";
import { clearLocalHistory } from "@/lib/history";
import { useLatestRequest } from "@/hooks/useLatestRequest";

const REAUTH_LEAD_MS = 60_000;
const ACCOUNT_LOAD_FAILED = "Couldn't load your Elefant account. Check your connection and try again.";

function isAccountGateReason(reason: string | undefined): boolean {
  return reason !== undefined && (/suspend/i.test(reason) || /mfa|two.?factor|2fa/i.test(reason));
}

// "paid" is Elefant mode: any signed-in account, Lite included, works through Elefant and spends that
// account's own quota and credits, which the server enforces (owner, 17 Nov). Only an anonymous
// session stays on the user's own Gemini key. What each plan includes is decided per feature.
function determineTier(me: MeResponse): Tier {
  return me.anonymous ? "free" : "paid";
}

export function useAuthProvider(): AuthContextValue {
  // Start in a loading state when a saved token exists, so a returning user
  // doesn't render as signed-out for the frame before loadUser kicks in.
  const [state, setState] = useState<AuthState>(() => ({
    ...AUTH_INITIAL,
    loading: !!getSavedToken(),
  }));

  const [needsReauth, setNeedsReauth] = useState(false);
  // Track the newest token even while its profile is pending or storage is unavailable.
  const sessionToken = useRef<string | null>(null);

  // Only the latest loadUser, or a logout since, may set state: a slow stale /me must not undo a later sign-in (#95).
  const begin = useLatestRequest();
  useEffect(() => () => { begin(); }, [begin]);

  const resetSession = useCallback(() => {
    begin();
    sessionToken.current = null;
    clearToken();
    setState(AUTH_INITIAL);
    setNeedsReauth(false);
  }, [begin]);

  const logout = useCallback(() => {
    resetSession();
    clearApiKey();
    clearLocalHistory();
  }, [resetSession]);

  const expireSession = useCallback(() => {
    resetSession();
    setNeedsReauth(true);
  }, [resetSession]);

  useEffect(() => onAuthExpired((token) => {
    if (sessionToken.current === token) expireSession();
  }), [expireSession]);

  const loadUser = useCallback(async (token: string) => {
    const isCurrent = begin();
    sessionToken.current = token;
    const expiresAt = tokenExpiresAt(token);
    if (expiresAt !== null && expiresAt <= Date.now()) {
      expireSession();
      return;
    }
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const user = await getMe(token);
      if (!isCurrent()) return;
      if (expiresAt !== null && expiresAt <= Date.now()) {
        expireSession();
        return;
      }
      const tier = determineTier(user);
      setState({ token, user, tier, loading: false });
      setNeedsReauth(false);
    } catch (err) {
      if (!isCurrent()) return;
      // Only a 401 means the token is bad. Any other failure keeps it, so a retry or the next open can use it (#87).
      if (err instanceof ApiError && err.isAuthError) {
        expireSession();
        return;
      }
      const message = err instanceof ApiError && err.status === 403 && isAccountGateReason(err.reason)
        ? err.message
        : ACCOUNT_LOAD_FAILED;
      setState({ ...AUTH_INITIAL, error: message });
    }
  }, [begin, expireSession]);

  // Check for saved token on mount
  useEffect(() => {
    const saved = getSavedToken();
    if (saved) {
      void loadUser(saved);
    }
  }, [loadUser]);

  useEffect(() => {
    if (!state.token) return;
    const expiresAt = tokenExpiresAt(state.token);
    if (expiresAt === null) return;

    const prompt = setTimeout(() => setNeedsReauth(true), Math.max(0, expiresAt - Date.now() - REAUTH_LEAD_MS));
    const expiry = setTimeout(() => {
      // Expire the old session without cancelling a sign-in the user already clicked.
      // A renewed token may already be saved while its /me request is still pending.
      if (getSavedToken() === state.token) clearToken();
      if (sessionToken.current === state.token) sessionToken.current = null;
      setState(AUTH_INITIAL);
      setNeedsReauth(true);
    }, Math.max(0, expiresAt - Date.now()));
    return () => {
      clearTimeout(prompt);
      clearTimeout(expiry);
    };
  }, [state.token]);

  const login = useCallback(async (tokenOrEmpty?: string) => {
    if (tokenOrEmpty) {
      saveToken(tokenOrEmpty);
      await loadUser(tokenOrEmpty);
      return;
    }
    const isCurrent = begin();
    const token = await openLoginDialog();
    if (!isCurrent()) {
      // Dialog completion persists the token before resolving, even after a logout.
      if (getSavedToken() === token) clearToken();
      return;
    }
    await loadUser(token);
  }, [begin, loadUser]);

  useEffect(() => {
    if (needsReauth) return showReauthPrompt(login, !state.token);
  }, [needsReauth, login, state.token]);

  return useMemo(
    () => ({ ...state, login, logout }),
    [state, login, logout],
  );
}
