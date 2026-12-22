// ABOUTME: Review panel for hosts with no document (Teams): paste text, review it, read the results.
// ABOUTME: Runs the same review as the Word task pane (reviewText) and shows the same results.

import { BreathMark } from "@/components/BreathMark";
import { useEffect, useRef, useState } from "react";
import { useSettings } from "@/store/settings";
import { useAuth } from "@/store/auth";
import { useUI } from "@/store/ui";
import { addToLocalHistory } from "@/lib/history";
import { AiDisclaimer } from "@/components/AiDisclaimer";
import { PopOutHostContext } from "@/components/PopOutLink";
import { useGoogleNotice } from "@/components/GoogleNotice";
import { useSendNotice } from "@/components/SendNotice";
import { reviewText, ReviewResults, type ReviewView } from "./ReviewPanel";

const MIN_REVIEW_CHARS = 10;

export function PastedReviewPanel() {
  const { settings } = useSettings();
  const { tier, token } = useAuth();
  const { openSettings } = useUI();
  const announce = useSendNotice();
  const { confirmGoogleSend, googleNotice } = useGoogleNotice();
  const [text, setText] = useState("");
  const [instructions, setInstructions] = useState("");
  const [loading, setLoading] = useState(false);
  const [cancellable, setCancellable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReviewView | null>(null);
  const cancel = useRef<AbortController | null>(null);

  useEffect(() => () => cancel.current?.abort(), []);

  const canReview = tier === "paid" ? !!token : !!settings.apiKey;

  function handleCancel() {
    cancel.current?.abort();
    cancel.current = null;
    setCancellable(false);
    setLoading(false);
  }

  async function handleReview() {
    setError(null);
    if (text.trim().length < MIN_REVIEW_CHARS) {
      setError(`Paste at least ${MIN_REVIEW_CHARS} characters to review.`);
      return;
    }
    setLoading(true);
    let controller: AbortController | null = null;
    try {
      const paid = tier === "paid" && !!token;
      const scope = instructions.trim()
        ? "pasted text and review instructions for review"
        : "pasted text for review";
      if (!paid && !(await confirmGoogleSend(settings.apiKey, scope))) return;
      if (!(await announce(paid ? "elefant" : "google"))) return;
      cancel.current?.abort();
      controller = new AbortController();
      cancel.current = controller;
      setCancellable(true);
      const response = await reviewText(
        text,
        { tier, token, apiKey: settings.apiKey, model: settings.model, instructions },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setResult(response);
      if (tier === "free") addToLocalHistory({ type: "review", summary: response.summary });
    } catch (err) {
      if (controller?.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Review failed");
    } finally {
      if (!controller || cancel.current === controller) {
        if (controller && cancel.current === controller) cancel.current = null;
        setCancellable(false);
        setLoading(false);
      }
    }
  }

  return (
    <PopOutHostContext value="Teams">
    <div className="space-y-3">
      {googleNotice}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste the text to review..."
        aria-label="Paste the text to review"
        rows={8}
        className="w-full resize-y rounded-md border border-border px-2.5 py-2 text-xs transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50"
      />

      <textarea
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        placeholder="Review instructions (optional)..."
        aria-label="Review instructions (optional)"
        rows={2}
        className="w-full resize-none rounded-md border border-border px-2.5 py-2 text-xs transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50"
      />

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void handleReview()}
          disabled={loading || !canReview}
          className="flex-1 rounded-md bg-primary dark:bg-primary-foreground px-3 py-2.5 text-xs font-medium text-primary-foreground dark:text-primary shadow-sm transition-colors hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? <><BreathMark pending size="sm" />Reviewing...</> : "Review Text"}
        </button>
        {cancellable && (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-md border border-input px-3 py-2.5 text-xs text-foreground hover:bg-muted"
          >
            Cancel
          </button>
        )}
      </div>

      {!canReview && (
        <button
          type="button"
          onClick={openSettings}
          className="w-full rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-warning/15"
        >
          {tier === "free"
            ? "Add your Gemini API key in Settings to get started →"
            : "Sign in to your Elefant account to review →"}
        </button>
      )}

      {error && (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">{error}</div>
      )}

      {result && (
        <>
          <ReviewResults result={result} />
          <AiDisclaimer />
        </>
      )}
    </div>
    </PopOutHostContext>
  );
}
