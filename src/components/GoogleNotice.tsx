// ABOUTME: The approved Google terms notice and a fail-closed gate for BYOK sends.
// ABOUTME: Remembers acceptance by key fingerprint through the settings store, with a session fallback when storage is blocked.

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { acknowledgeGoogleKey, googleKeyHash, hasGoogleAcknowledgement } from "@/store/settings";
import { useHost } from "@/store/host";
import { signInNeedsClick } from "@/api/auth";

// Session-memory fallback populated only when localStorage is blocked (e.g. strict iframe sandboxes).
const sessionAcknowledgements = new Set<string>();

export function resetGoogleNoticeSession(): void {
  sessionAcknowledgements.clear();
}

export function GoogleNotice({
  onAccept,
  onCancel,
  scope,
}: {
  onAccept: () => void;
  onCancel: () => void;
  scope?: string;
}) {
  const host = useHost();
  const hostName = signInNeedsClick() ? "Teams" : host.noun === "message" ? "Outlook" : "Word";
  const title = useId();
  const body = useId();
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    cancel.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={title}
      aria-describedby={body}
      className="fixed inset-0 z-30 flex items-center justify-center overflow-y-auto bg-background/95 p-4"
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); onCancel(); }
        if (event.key === "Tab") {
          const controls = event.currentTarget.querySelectorAll<HTMLElement>("a, button");
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}
    >
      <div className="max-w-xs space-y-3">
        <h2 id={title} className="text-sm font-semibold text-foreground">Before you send this to Google</h2>
        <div id={body} className="space-y-3 text-xs leading-relaxed text-muted-foreground">
          <p>This free review or draft runs on your own Google Gemini key. Your key and the text you provide go straight from {hostName} to Google, not to Elefant.</p>
          {scope && <p className="font-medium text-foreground">This request sends: {scope}.</p>}
          <p>
            If your key is unpaid, Google may use what you send to improve its products, and its reviewers may read it. For client work, use a{" "}
            <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noopener noreferrer" className="text-link underline">paid-tier key</a>.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={onAccept} className="rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90">I understand</button>
          <button ref={cancel} type="button" onClick={onCancel} className="rounded-md border border-input px-3 py-2 text-xs text-foreground hover:bg-muted">Cancel</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function useGoogleNotice() {
  const [asking, setAsking] = useState<{ scope?: string } | null>(null);
  const pending = useRef<{ hash: string; resolve: (accepted: boolean) => void } | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, []);

  async function confirmGoogleSend(apiKey: string, scope?: string): Promise<boolean> {
    if (!apiKey) return false;
    const hash = await googleKeyHash(apiKey);
    if (!mounted.current) return false;
    if (hasGoogleAcknowledgement(hash) || sessionAcknowledgements.has(hash)) return true;
    // A second action must never release an earlier unacknowledged send.
    pending.current?.resolve(false);
    return new Promise<boolean>((resolve) => {
      pending.current = { hash, resolve };
      setAsking({ scope });
    });
  }

  function finish(accepted: boolean) {
    const request = pending.current;
    if (!request) return;
    if (accepted) {
      try {
        acknowledgeGoogleKey(request.hash);
      } catch {
        // Blocked storage falls back to session memory so BYOK remains usable for this session.
        sessionAcknowledgements.add(request.hash);
      }
    }
    pending.current = null;
    setAsking(null);
    request.resolve(accepted);
  }

  return {
    confirmGoogleSend,
    googleNotice: asking ? <GoogleNotice scope={asking.scope} onAccept={() => finish(true)} onCancel={() => finish(false)} /> : null,
  };
}
