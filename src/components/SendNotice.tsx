// ABOUTME: Tells people where their text goes: a one-time Elefant screen, then a short toast on every send.
// ABOUTME: Panels await useSendNotice()(destination) before sending; returns false if cancelled, or true immediately without a provider.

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

type Announce = (to: Destination) => Promise<boolean>;

const SendNoticeContext = createContext<Announce>(async () => true);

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
  // The destination on screen, and every send waiting on its Continue or Cancel.
  const [asking, setAsking] = useState<Destination | null>(null);
  const askingRef = useRef<Destination | null>(null);
  const waiting = useRef<Partial<Record<Destination, { promise: Promise<boolean>; resolve: (accepted: boolean) => void }>>>({});
  // Acceptance this session, so blocked storage still asks only once.
  const acceptedNow = useRef(new Set<Destination>());
  const [toast, setToast] = useState<Destination | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const continueRef = useRef<HTMLButtonElement>(null);

  useEffect(() => () => {
    clearTimeout(timer.current);
    for (const key of Object.keys(waiting.current) as Destination[]) {
      waiting.current[key]?.resolve(false);
      delete waiting.current[key];
    }
  }, []);

  const announce = useCallback<Announce>(async (to) => {
    if (SCREEN[to] && !acceptedNow.current.has(to) && !storedAcceptance(to)) {
      if (!waiting.current[to]) {
        let resolve: (accepted: boolean) => void = () => {};
        const promise = new Promise<boolean>((done) => { resolve = done; });
        waiting.current[to] = { promise, resolve };
      }
      askingRef.current = to;
      setAsking(to);
      const accepted = await waiting.current[to]!.promise;
      if (!accepted) return false;
    }
    setToast(to);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), SEND_TOAST_MS);
    return true;
  }, []);

  const finishAsking = useCallback((accepted: boolean) => {
    const current = askingRef.current;
    if (!current) return;
    if (accepted) {
      acceptedNow.current.add(current);
      try {
        localStorage.setItem(ACCEPTED_KEY(current), new Date().toISOString());
      } catch {
        // Storage blocked: this session remembers instead.
      }
    }
    waiting.current[current]?.resolve(accepted);
    delete waiting.current[current];
    const other = (Object.keys(waiting.current) as Destination[])[0] ?? null;
    askingRef.current = other;
    setAsking(other);
  }, []);

  const handleContinue = useCallback(() => finishAsking(true), [finishAsking]);
  const handleCancel = useCallback(() => finishAsking(false), [finishAsking]);

  useEffect(() => {
    if (!asking) return;
    const previous = document.activeElement;
    continueRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [asking, handleCancel]);

  return (
    <SendNoticeContext value={announce}>
      <div inert={!!asking} className="contents">{children}</div>
      {asking && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="send-notice-title"
          className="fixed inset-0 z-20 flex items-center justify-center overflow-y-auto bg-background/95 p-4"
          onKeyDown={(event) => {
            if (event.key === "Tab") {
              const controls = event.currentTarget.querySelectorAll<HTMLElement>("a, button");
              const first = controls[0];
              const last = controls[controls.length - 1];
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
          }}
        >
          <div className="max-w-xs space-y-3 text-center">
            <h2 id="send-notice-title" className="text-sm font-semibold text-foreground">Where your text goes</h2>
            <p className="text-xs leading-relaxed text-muted-foreground">{SCREEN[asking]}</p>
            <div className="flex justify-center gap-2">
              <button
                ref={continueRef}
                type="button"
                autoFocus
                onClick={handleContinue}
                className="rounded-md bg-primary dark:bg-primary-foreground px-4 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90"
              >
                Continue
              </button>
              <button
                type="button"
                onClick={handleCancel}
                className="rounded-md border border-input px-4 py-2 text-xs text-foreground hover:bg-muted"
              >
                Cancel
              </button>
            </div>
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
