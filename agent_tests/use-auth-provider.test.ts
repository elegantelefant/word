// ABOUTME: Tests for useAuthProvider hook — login, logout, tier detection, saved token.
// ABOUTME: Mocks api/account and api/auth to isolate hook state transitions.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup, screen, fireEvent } from "@testing-library/react";
import { useAuthProvider } from "@/hooks/useAuth";
import { getMe } from "@/api/account";
import { getSavedToken, clearToken, openLoginDialog } from "@/api/auth";
import { clearApiKey } from "@/store/settings";
import { clearLocalHistory } from "@/lib/history";

vi.mock("@/api/account", () => ({
  getMe: vi.fn(),
}));

vi.mock("@/store/settings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/store/settings")>(),
  clearApiKey: vi.fn(),
}));

vi.mock("@/lib/history", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/history")>(),
  clearLocalHistory: vi.fn(),
}));

vi.mock("@/api/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/auth")>(),
  getSavedToken: vi.fn(() => null),
  saveToken: vi.fn(),
  clearToken: vi.fn(),
  openLoginDialog: vi.fn(),
}));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.mocked(getSavedToken).mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const PAID_ME = {
  user: { id: "u1", email: "a@b.com", name: "Alice" },
  org: { id: "o1", name: "LegalCo", slug: "legalco", accountType: "commercial" },
  entitlements: { source: "none", plan: "pro", expiresAt: null },
};

const GUEST_ME = {
  user: { id: "u2", email: "b@b.com", name: "Bob" },
  org: null,
  entitlements: { source: "none" },
  anonymous: true,
};

describe("useAuthProvider", () => {
  it("starts in initial state when no saved token", () => {
    const { result } = renderHook(() => useAuthProvider());
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.tier).toBe("free");
  });

  it("starts not-loading when there is no saved token", () => {
    const { result } = renderHook(() => useAuthProvider());
    expect(result.current.loading).toBe(false);
  });

  it("starts in a loading state when a saved token exists", async () => {
    const { getSavedToken } = await import("@/api/auth");
    const { getMe } = await import("@/api/account");
    vi.mocked(getSavedToken).mockReturnValue("saved-tok");
    // Never resolves, so we can observe the initial render rather than the
    // state after loadUser settles.
    vi.mocked(getMe).mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useAuthProvider());
    expect(result.current.loading).toBe(true);
  });

  it("loads saved token on mount", async () => {
    const { getSavedToken } = await import("@/api/auth");
    const { getMe } = await import("@/api/account");
    vi.mocked(getSavedToken).mockReturnValue("saved-tok");
    vi.mocked(getMe).mockResolvedValue(PAID_ME);

    const { result } = renderHook(() => useAuthProvider());

    // Wait for async loadUser to complete
    await vi.waitFor(() => {
      expect(result.current.token).toBe("saved-tok");
    });
    expect(result.current.user).toEqual(PAID_ME);
    expect(result.current.tier).toBe("paid");
  });

  it("keeps an anonymous session on own-key mode", async () => {
    const { getMe } = await import("@/api/account");
    vi.mocked(getMe).mockResolvedValue(GUEST_ME);

    const { result } = renderHook(() => useAuthProvider());

    await act(async () => {
      await result.current.login("free-tok");
    });

    expect(result.current.tier).toBe("free");
    expect(result.current.user).toEqual(GUEST_ME);
  });

  it("puts a trial account on Elefant mode, like any signed-in account", async () => {
    const trialMe = {
      ...PAID_ME,
      org: { ...PAID_ME.org, accountType: "trial" },
      entitlements: { ...PAID_ME.entitlements, plan: "lite", isTrialWindowLive: true },
    };
    const { getMe } = await import("@/api/account");
    vi.mocked(getMe).mockResolvedValue(trialMe);

    const { result } = renderHook(() => useAuthProvider());

    await act(async () => {
      await result.current.login("trial-tok");
    });

    expect(result.current.tier).toBe("paid");
  });

  it.each([null, undefined])("loads a profile whose organization is %s", async (org) => {
    const { getMe } = await import("@/api/account");
    vi.mocked(getMe).mockResolvedValue({ ...PAID_ME, org });
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {
      await result.current.login("orgless-tok");
    });
    expect(result.current.token).toBe("orgless-tok");
    expect(result.current.user?.org).toBe(org);
  });

  it("login with token saves and loads user", async () => {
    const { getMe } = await import("@/api/account");
    const { saveToken } = await import("@/api/auth");
    vi.mocked(getMe).mockResolvedValue(PAID_ME);

    const { result } = renderHook(() => useAuthProvider());

    await act(async () => {
      await result.current.login("my-tok");
    });

    expect(saveToken).toHaveBeenCalledWith("my-tok");
    expect(result.current.token).toBe("my-tok");
    expect(result.current.user).toEqual(PAID_ME);
  });

  it("login without token opens dialog", async () => {
    const { getMe } = await import("@/api/account");
    const { openLoginDialog } = await import("@/api/auth");
    vi.mocked(openLoginDialog).mockResolvedValue("dialog-tok");
    vi.mocked(getMe).mockResolvedValue(PAID_ME);

    const { result } = renderHook(() => useAuthProvider());

    await act(async () => {
      await result.current.login();
    });

    expect(openLoginDialog).toHaveBeenCalled();
    expect(result.current.token).toBe("dialog-tok");
  });

  it("logout clears token, BYOK apiKey, and local history and resets state (#195)", async () => {
    const { getMe } = await import("@/api/account");
    const { clearToken } = await import("@/api/auth");
    vi.mocked(getMe).mockResolvedValue(PAID_ME);

    const { result } = renderHook(() => useAuthProvider());

    await act(async () => {
      await result.current.login("tok");
    });

    expect(result.current.token).toBe("tok");

    act(() => {
      result.current.logout();
    });

    expect(clearToken).toHaveBeenCalled();
    expect(clearApiKey).toHaveBeenCalled();
    expect(clearLocalHistory).toHaveBeenCalled();
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.tier).toBe("free");
  });

  it("clears token when getMe answers 401 without wiping BYOK key or local history", async () => {
    const { getMe } = await import("@/api/account");
    const { ApiError } = await import("@/api/client");
    const { clearToken, getSavedToken } = await import("@/api/auth");
    vi.mocked(getSavedToken).mockReturnValue("bad-tok");
    vi.mocked(getMe).mockRejectedValue(new ApiError(401, "Session expired. Please sign in again."));

    const { result } = renderHook(() => useAuthProvider());

    await vi.waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(clearToken).toHaveBeenCalled();
    expect(clearApiKey).not.toHaveBeenCalled();
    expect(clearLocalHistory).not.toHaveBeenCalled();
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
  });

  it.each([
    ["account_suspended", "Your Elefant account is currently suspended. Visit elefant.legal or contact support for help."],
    ["mfa_required", "Two-factor authentication is required for your account. Complete setup at elefant.legal, then sign in again."],
  ])("surfaces calm 403 %s message from /me instead of generic network error (#195)", async (reason, message) => {
    const { getMe } = await import("@/api/account");
    const { ApiError } = await import("@/api/client");
    const { getSavedToken } = await import("@/api/auth");
    vi.mocked(getSavedToken).mockReturnValue("saved-tok");
    vi.mocked(getMe).mockRejectedValue(new ApiError(403, message, reason));

    const { result } = renderHook(() => useAuthProvider());

    await vi.waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBe(message);
  });
});

function tokenExpiringIn(milliseconds: number): string {
  return `header.${btoa(JSON.stringify({ exp: (Date.now() + milliseconds) / 1000 }))}.signature`;
}

describe("useAuthProvider click-to-reauth", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
    vi.mocked(getMe).mockResolvedValue(PAID_ME);
  });

  it("prompts one minute before expiry and schedules the next prompt after a click", async () => {
    const saved = tokenExpiringIn(3_600_000);
    const renewed = tokenExpiringIn(7_200_000);
    const next = tokenExpiringIn(10_800_000);
    vi.mocked(getSavedToken).mockReturnValue(saved);
    vi.mocked(openLoginDialog).mockResolvedValueOnce(renewed).mockResolvedValueOnce(next);
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});

    await act(async () => { await vi.advanceTimersByTimeAsync(3_539_999); });
    expect(openLoginDialog).not.toHaveBeenCalled();
    expect(result.current.token).toBe(saved);

    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(openLoginDialog).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in again" })); });
    expect(openLoginDialog).toHaveBeenCalledTimes(1);
    expect(getMe).toHaveBeenLastCalledWith(renewed);
    expect(result.current.token).toBe(renewed);
    expect(result.current.tier).toBe("paid");

    await act(async () => { await vi.advanceTimersByTimeAsync(3_599_999); });
    expect(openLoginDialog).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(openLoginDialog).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in again" })); });
    expect(openLoginDialog).toHaveBeenCalledTimes(2);
    expect(result.current.token).toBe(next);
  });

  it("keeps a failed click retryable, then logs out at expiry", async () => {
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(3_600_000));
    vi.mocked(openLoginDialog).mockRejectedValue(new Error("Login dialog was closed"));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    expect(result.current.tier).toBe("paid");

    await act(async () => { await vi.advanceTimersByTimeAsync(3_540_000); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in again" })); });
    expect(openLoginDialog).toHaveBeenCalledTimes(1);
    expect(result.current.tier).toBe("paid");
    expect(screen.getByRole("status")).toHaveTextContent("Sign-in didn't finish.");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(clearToken).toHaveBeenCalledTimes(1);
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.tier).toBe("free");
    expect(result.current.loading).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
    expect(openLoginDialog).toHaveBeenCalledTimes(1);
  });

  it.each([-1000, 0])("clears a saved token expired by %i ms without loading a profile", async (offset) => {
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(offset));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});

    expect(clearToken).toHaveBeenCalledTimes(1);
    expect(getMe).not.toHaveBeenCalled();
    expect(openLoginDialog).not.toHaveBeenCalled();
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("prompts immediately when the saved token is inside the reauth window", async () => {
    const renewed = tokenExpiringIn(3_600_000);
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(30_000));
    vi.mocked(openLoginDialog).mockResolvedValue(renewed);
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(openLoginDialog).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in again" })); });
    expect(openLoginDialog).toHaveBeenCalledTimes(1);
    expect(result.current.token).toBe(renewed);
  });

  it("cancels the expiry timers on logout", async () => {
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(3_600_000));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    act(() => { result.current.logout(); });

    await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
    expect(openLoginDialog).not.toHaveBeenCalled();
    expect(result.current.token).toBeNull();
  });

  it("cancels the expiry timers on unmount", async () => {
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(3_600_000));
    const { unmount } = renderHook(() => useAuthProvider());
    await act(async () => {});
    unmount();

    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(openLoginDialog).not.toHaveBeenCalled();
  });

  it("discards a clicked dialog result delivered after logout", async () => {
    const renewed = tokenExpiringIn(7_200_000);
    let finishDialog!: (token: string) => void;
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(3_600_000));
    vi.mocked(openLoginDialog).mockReturnValue(new Promise((resolve) => { finishDialog = resolve; }));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(3_540_000); });
    let pending!: Promise<void>;
    await act(async () => { pending = result.current.login(); });
    act(() => { result.current.logout(); });

    // The real dialog saves its token before resolving.
    vi.mocked(getSavedToken).mockReturnValue(renewed);
    await act(async () => { finishDialog(renewed); await pending; });
    expect(clearToken).toHaveBeenCalledTimes(2);
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(result.current.token).toBeNull();
  });

  it("does not show an account error for a clicked sign-in that fails after logout (#87)", async () => {
    let failProfile!: (error: Error) => void;
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(3_600_000));
    vi.mocked(getMe).mockResolvedValueOnce(PAID_ME)
      .mockReturnValueOnce(new Promise((_, reject) => { failProfile = reject; }));
    vi.mocked(openLoginDialog).mockResolvedValue(tokenExpiringIn(7_200_000));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(3_540_000); });
    let pending!: Promise<void>;
    await act(async () => { pending = result.current.login(); });
    act(() => { result.current.logout(); });

    const { NetworkError } = await import("@/api/client");
    await act(async () => { failProfile(new NetworkError("Network request failed. Check your connection.")); await pending; });
    expect(result.current.error).toBeUndefined();
  });

  it("does not restore a clicked sign-in profile that arrives after logout", async () => {
    let finishProfile!: (user: typeof PAID_ME) => void;
    vi.mocked(getSavedToken).mockReturnValue(tokenExpiringIn(3_600_000));
    vi.mocked(getMe).mockResolvedValueOnce(PAID_ME)
      .mockReturnValueOnce(new Promise((resolve) => { finishProfile = resolve; }));
    vi.mocked(openLoginDialog).mockResolvedValue(tokenExpiringIn(7_200_000));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(3_540_000); });
    let pending!: Promise<void>;
    await act(async () => { pending = result.current.login(); });
    expect(getMe).toHaveBeenCalledTimes(2);
    act(() => { result.current.logout(); });

    await act(async () => { finishProfile(PAID_ME); await pending; });
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
  });
});

describe("useAuthProvider in a host where sign-in needs a click (Teams)", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
    vi.mocked(getMe).mockResolvedValue(PAID_ME);
    const { setClickOnlySignIn } = await import("@/api/auth");
    setClickOnlySignIn(async () => "teams.jwt.token");
  });

  afterEach(async () => {
    const { setClickOnlySignIn } = await import("@/api/auth");
    setClickOnlySignIn(null);
  });

  it("does not reopen sign-in on a timer, so the user stays signed in until the token expires", async () => {
    const saved = tokenExpiringIn(3_600_000);
    vi.mocked(getSavedToken).mockReturnValue(saved);
    vi.mocked(openLoginDialog).mockResolvedValue(tokenExpiringIn(7_200_000));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});

    await act(async () => { await vi.advanceTimersByTimeAsync(3_599_000); });
    expect(openLoginDialog).not.toHaveBeenCalled();
    expect(result.current.token).toBe(saved);
  });
});

describe("useAuthProvider with overlapping account loads (#95)", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  it("keeps a sign-in made while the saved token's slow /me was still pending and then failed", async () => {
    const first = deferred<typeof PAID_ME>();
    vi.mocked(getSavedToken).mockReturnValue("saved-token");
    vi.mocked(getMe).mockImplementation((token) => token === "saved-token" ? first.promise : Promise.resolve(PAID_ME));
    const { result } = renderHook(() => useAuthProvider());

    await act(async () => { await result.current.login("fresh-token"); });
    await act(async () => { first.reject(new Error("Network error")); });

    expect({ token: result.current.token, tier: result.current.tier, error: result.current.error })
      .toEqual({ token: "fresh-token", tier: "paid", error: undefined });
  });

  it("keeps a sign-in when the saved token's slow /me then answers 401", async () => {
    const { ApiError } = await import("@/api/client");
    const first = deferred<typeof PAID_ME>();
    vi.mocked(getSavedToken).mockReturnValue("saved-token");
    vi.mocked(getMe).mockImplementation((token) => token === "saved-token" ? first.promise : Promise.resolve(PAID_ME));
    const { result } = renderHook(() => useAuthProvider());

    await act(async () => { await result.current.login("fresh-token"); });
    await act(async () => { first.reject(new ApiError(401, "Unauthorized")); });

    expect({ token: result.current.token, cleared: vi.mocked(clearToken).mock.calls.length }).toEqual({ token: "fresh-token", cleared: 0 });
  });

  it("keeps a sign-in when the saved token's slow /me then succeeds for the earlier account", async () => {
    const first = deferred<typeof PAID_ME>();
    vi.mocked(getSavedToken).mockReturnValue("saved-token");
    vi.mocked(getMe).mockImplementation((token) => token === "saved-token" ? first.promise : Promise.resolve(PAID_ME));
    const { result } = renderHook(() => useAuthProvider());

    await act(async () => { await result.current.login("fresh-token"); });
    await act(async () => { first.resolve(GUEST_ME); });

    expect({ token: result.current.token, tier: result.current.tier }).toEqual({ token: "fresh-token", tier: "paid" });
  });

  it("stays signed out when a /me pending at logout answers afterwards", async () => {
    const first = deferred<typeof PAID_ME>();
    vi.mocked(getSavedToken).mockReturnValue("saved-token");
    vi.mocked(getMe).mockReturnValue(first.promise);
    const { result } = renderHook(() => useAuthProvider());

    act(() => result.current.logout());
    await act(async () => { first.resolve(PAID_ME); });

    expect(result.current.token).toBeNull();
  });
});
