// ABOUTME: Tests for useJob hook state transitions.
// ABOUTME: Verifies idle→polling→completed/failed flow.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup, screen, fireEvent } from "@testing-library/react";
import { useJob } from "@/hooks/useJob";
import { useAuthProvider } from "@/hooks/useAuth";
import { saveToken, getSavedToken, clearToken, setClickOnlySignIn } from "@/api/auth";
import { apiFetch } from "@/api/client";

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  clearToken();
});

describe("useJob", () => {
  it("starts in idle state", () => {
    const { result } = renderHook(() => useJob());
    expect(result.current.state).toBe("idle");
    expect(result.current.result).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("transitions to completed on successful poll", async () => {
    const jobStatus = { id: "j1", type: "review", status: "completed", createdAt: "2025-01-01" };
    const jobResult = { id: "j1", status: "completed", result: { summary: "Good" } };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(jobStatus)))
      .mockResolvedValueOnce(new Response(JSON.stringify(jobResult)));

    const { result } = renderHook(() => useJob());

    await act(async () => {
      await result.current.poll("j1", "token");
    });

    expect(result.current.state).toBe("completed");
    expect(result.current.result).toEqual(jobResult);
    expect(result.current.error).toBeNull();
  });

  it("transitions to failed on poll error", async () => {
    const failed = { id: "j1", type: "review", status: "failed", createdAt: "2025-01-01", error: "Boom" };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(failed)));

    const { result } = renderHook(() => useJob());

    await act(async () => {
      try {
        await result.current.poll("j1", "token");
      } catch {
        // expected
      }
    });

    expect(result.current.state).toBe("failed");
    expect(result.current.error).toBe("Boom");
  });

  it("resets to idle state", async () => {
    const jobStatus = { id: "j1", type: "review", status: "completed", createdAt: "2025-01-01" };
    const jobResult = { id: "j1", status: "completed", result: { summary: "Good" } };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(jobStatus)))
      .mockResolvedValueOnce(new Response(JSON.stringify(jobResult)));

    const { result } = renderHook(() => useJob());

    await act(async () => {
      await result.current.poll("j1", "token");
    });

    expect(result.current.state).toBe("completed");

    act(() => {
      result.current.reset();
    });

    expect(result.current.state).toBe("idle");
    expect(result.current.result).toBeNull();
    expect(result.current.error).toBeNull();
  });
});

afterEach(() => {
  cleanup();
  setClickOnlySignIn(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const profile = { user: { id: "u1", name: "Alice", email: "alice@example.com" }, org: null };
const jwt = (lifetime: number) => `header.${btoa(JSON.stringify({ exp: (Date.now() + lifetime) / 1000 }))}.signature`;

describe("auth expiry and API failures", () => {
  it.each(["Word", "Outlook", "Teams"])("prompts in %s and opens sign-in only on a click", async (host) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
    const saved = jwt(3_600_000);
    const renewed = jwt(7_200_000);
    saveToken(saved);
    const signIn = vi.fn(async () => renewed);
    const displayDialogAsync = vi.fn();
    vi.stubGlobal("Word", host === "Word" ? {} : undefined);
    vi.stubGlobal("Office", { context: { mailbox: host === "Outlook" ? { item: {} } : undefined, ui: { displayDialogAsync } } });
    if (host === "Teams") setClickOnlySignIn(signIn);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(profile)));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});

    await act(async () => { await vi.advanceTimersByTimeAsync(3_539_999); });
    expect(screen.queryByRole("button", { name: "Sign in again" })).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("status")).toHaveTextContent("Your Elefant session is ending. Sign in again to keep using your account.");
    expect(signIn).not.toHaveBeenCalled();
    expect(displayDialogAsync).not.toHaveBeenCalled();
    expect(result.current.token).toBe(saved);

    // All hosts use the shared click handler; the Office exchange itself is covered in auth.test.ts.
    setClickOnlySignIn(signIn);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in again" })); });
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(result.current.token).toBe(renewed);
    expect(getSavedToken()).toBe(renewed);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("clears paid state at expiry and keeps a clickable prompt", async () => {
    vi.useFakeTimers();
    saveToken(jwt(30_000));
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify(profile)));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current).toMatchObject({ token: null, user: null, tier: "free", loading: false });
    expect(getSavedToken()).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Your Elefant session has expired. Sign in again to continue.");
  });

  it("clears paid state on a non-profile endpoint's 401 and invalidates a pending profile", async () => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(profile)))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => { await result.current.login("paid-token"); });
    expect(result.current.tier).toBe("paid");
    let pending!: Promise<void>;
    act(() => { pending = result.current.login("pending-token"); });
    await act(async () => { await expect(apiFetch("/jobs/j1", "pending-token")).rejects.toMatchObject({ status: 401 }); });
    expect(result.current).toMatchObject({ token: null, user: null, tier: "free", loading: false });
    expect(getSavedToken()).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeEnabled();
    await act(async () => { finish(new Response(JSON.stringify(profile))); await pending; });
    expect(result.current.token).toBeNull();
  });

  it.each([
    ["profile", false], ["profile", true], ["job", false], ["job", true],
  ] as const)("preserves renewed auth when an earlier %s returns 401 (new profile pending: %s)", async (endpoint, pendingProfile) => {
    let finishEarlier!: (response: Response) => void;
    let finishRenewed!: (response: Response) => void;
    const renewedProfile = { user: { id: "u2", name: "Bob", email: "bob@example.com" }, org: null };
    const fetchMock = vi.spyOn(globalThis, "fetch");
    if (endpoint === "job") fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(profile)));
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { finishEarlier = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishRenewed = resolve; }));
    if (endpoint === "profile") saveToken("earlier-token");
    const { result } = renderHook(() => useAuthProvider());
    let earlierRequest!: Promise<unknown>;
    if (endpoint === "job") {
      await act(async () => { await result.current.login("earlier-token"); });
      earlierRequest = apiFetch("/jobs/j1", "earlier-token").catch((error) => error);
    }
    let signIn!: Promise<void>;
    act(() => { signIn = result.current.login("renewed-token"); });
    if (!pendingProfile) {
      await act(async () => { finishRenewed(new Response(JSON.stringify(renewedProfile))); await signIn; });
    }

    await act(async () => {
      finishEarlier(new Response("Unauthorized", { status: 401 }));
      if (endpoint === "job") expect(await earlierRequest).toMatchObject({ status: 401 });
    });
    expect(getSavedToken()).toBe("renewed-token");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    if (pendingProfile) {
      expect(result.current.loading).toBe(true);
      await act(async () => { finishRenewed(new Response(JSON.stringify(renewedProfile))); await signIn; });
    }
    expect(result.current).toMatchObject({ token: "renewed-token", user: renewedProfile, tier: "paid", loading: false });
  });

  it("preserves renewed in-memory auth on an earlier 401 when token storage cannot be read", async () => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(profile)))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(new Response(JSON.stringify(profile)));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => { await result.current.login("earlier-token"); });
    const earlierRequest = apiFetch("/review", "earlier-token");
    await act(async () => { await result.current.login("renewed-token"); });
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });
    await act(async () => {
      finish(new Response("Unauthorized", { status: 401 }));
      await expect(earlierRequest).rejects.toMatchObject({ status: 401 });
    });
    read.mockRestore();
    expect(getSavedToken()).toBe("renewed-token");
    expect(result.current).toMatchObject({ token: "renewed-token", user: profile, tier: "paid", loading: false });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("clears in-memory auth on 401 even when the host blocks token storage", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(profile)))
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => { await result.current.login("paid-token"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });

    await act(async () => { await expect(apiFetch("/review", "paid-token")).rejects.toMatchObject({ status: 401 }); });
    expect(result.current).toMatchObject({ token: null, user: null, tier: "free", loading: false });
  });

  it("accepts a clicked sign-in completed after the old token expires", async () => {
    vi.useFakeTimers();
    let finish!: (token: string) => void;
    const signIn = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    setClickOnlySignIn(signIn);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(profile)));
    saveToken(jwt(30_000));
    const renewed = jwt(3_600_000);
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Sign in again" })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.token).toBeNull();
    await act(async () => { finish(renewed); });
    expect(result.current.token).toBe(renewed);
    expect(getSavedToken()).toBe(renewed);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not restore a token that expires while its profile is loading", async () => {
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    saveToken(jwt(30_000));
    const { result } = renderHook(() => useAuthProvider());
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await act(async () => { finish(new Response(JSON.stringify(profile))); });
    expect(result.current).toMatchObject({ token: null, user: null, tier: "free", loading: false });
    expect(getSavedToken()).toBeNull();
  });

  it("removes the prompt and timers on logout and unmount", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(profile)));
    const { result, unmount } = renderHook(() => useAuthProvider());
    await act(async () => { await result.current.login(jwt(30_000)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => result.current.logout());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await act(async () => { await result.current.login(jwt(30_000)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole("status")).toBeInTheDocument();
    unmount();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });
});
