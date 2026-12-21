// ABOUTME: Tells people where their text goes: a one-time Elefant screen, then a short toast on every send.
// ABOUTME: Panels await useSendNotice()(destination) before sending; without the provider it resolves at once.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export type Destination = "google" | "elefant";

// How long the per-send toast stays before it fades on its own.
export const SEND_TOAST_MS = 2500;

const ACCEPTED_KEY = (to: Destination) => `elefant_send_ack_${to}`;

// One screen per destination: Google's is the GoogleNotice every BYOK send passes first (#116).
const SCREEN: Partial<Record<Destination, string>> = {
  elefant: "When you're signed in, the text you send goes from this device to Elefant, under your Elefant account.",
};
const TOAST: Record<Destination, string> = {
  google: "On its way to Google, with your key",
  elefant: "On its way to Elefant",
};

type Announce = (to: Destination) => Promise<void>;

const SendNoticeContext = createContext<Announce>(async () => {});

export function useSendNotice(): Announce {
  return useContext(SendNoticeContext);
}

function storedAcceptance(to: Destination): boolean {
  try {
    return localStorage.getItem(ACCEPTED_KEY(to)) !== null;
  } catch {
    return false;
  }
}

export function SendNoticeProvider({ children }: { children: ReactNode }) {
  // The destination on screen, and every send waiting on its Continue.
  const [asking, setAsking] = useState<Destination | null>(null);
  const waiting = useRef<Partial<Record<Destination, { promise: Promise<boolean>; resolve: (accepted: boolean) => void }>>>({});
  // Acceptance this session, so blocked storage still asks only once.
  const acceptedNow = useRef(new Set<Destination>());
  const [toast, setToast] = useState<Destination | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => {
    clearTimeout(timer.current);
    for (const request of Object.values(waiting.current)) request?.resolve(false);
    waiting.current = {};
  }, []);

  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!asking) previousFocus.current?.focus();
  }, [asking]);

  const announce = useCallback<Announce>(async (to) => {
    if (SCREEN[to] && !acceptedNow.current.has(to) && !storedAcceptance(to)) {
      if (!waiting.current[to]) {
        if (document.activeElement instanceof HTMLElement) previousFocus.current = document.activeElement;
        let resolve: (accepted: boolean) => void = () => {};
        const promise = new Promise<boolean>((done) => { resolve = done; });
        waiting.current[to] = { promise, resolve };
      }
      setToast(null);
      setAsking(to);
      // Existing callers catch errors and show their message. An empty AbortError
      // cancels quietly there too, while preventing their awaited send from running.
      if (!await waiting.current[to]!.promise) throw Object.assign(new Error(""), { name: "AbortError" });
    }
    setToast(to);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), SEND_TOAST_MS);
  }, []);

  function handleContinue() {
    if (!asking) return;
    acceptedNow.current.add(asking);
    try {
      localStorage.setItem(ACCEPTED_KEY(asking), new Date().toISOString());
    } catch {
      // Storage blocked: this session remembers instead.
    }
    waiting.current[asking]?.resolve(true);
    delete waiting.current[asking];
    const other = (Object.keys(waiting.current) as Destination[])[0];
    setAsking(other ?? null);
  }

  function handleCancel() {
    if (!asking) return;
    waiting.current[asking]?.resolve(false);
    delete waiting.current[asking];
    setAsking(null);
    setToast(null);
  }

  return (
    <SendNoticeContext value={announce}>
      <div inert={!!asking} className="contents">{children}</div>
      {asking && (
        <div role="dialog" aria-modal="true" aria-labelledby="send-notice-title" aria-describedby="send-notice-body" className="fixed inset-0 z-20 flex items-center justify-center overflow-y-auto bg-background/95 p-4"
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); handleCancel(); }
            if (event.key === "Tab") {
              const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button");
              const first = buttons[0];
              const last = buttons[buttons.length - 1];
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
          }}
        >
          <div className="max-w-xs space-y-3 text-center">
            <h2 id="send-notice-title" className="text-sm font-semibold text-foreground">Where your text goes</h2>
            <p id="send-notice-body" className="text-xs leading-relaxed text-muted-foreground">{SCREEN[asking]}</p>
            <button
              type="button"
              autoFocus
              onClick={handleContinue}
              className="rounded-md bg-primary dark:bg-primary-foreground px-4 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90"
            >
              Continue
            </button>
            <button type="button" onClick={handleCancel} className="ml-2 rounded-md border border-input px-4 py-2 text-xs text-foreground hover:bg-muted">Cancel</button>
          </div>
        </div>
      )}
      {/* Always mounted, so screen readers announce the text when it arrives. */}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-10 z-10 flex justify-center">
        {toast && <span className="rounded-full bg-foreground/85 px-3 py-1 text-[11px] text-background shadow-sm">{TOAST[toast]}</span>}
      </div>
    </SendNoticeContext>
  );
}
