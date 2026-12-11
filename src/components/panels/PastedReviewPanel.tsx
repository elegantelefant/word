// ABOUTME: Review panel for hosts with no document (Teams): paste text, review it, read the results.
// ABOUTME: Runs the same review as the Word task pane (reviewText) and shows the same results.

import { BreathMark } from "@/components/BreathMark";
import { useState } from "react";
import { useSettings } from "@/store/settings";
import { useAuth } from "@/store/auth";
import { useUI } from "@/store/ui";
import { addToLocalHistory } from "@/lib/history";
import { AiDisclaimer } from "@/components/AiDisclaimer";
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
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReviewView | null>(null);

  const canReview = tier === "paid" ? !!token : !!settings.apiKey;

  async function handleReview() {
    setError(null);
    setResult(null);
    if (text.trim().length < MIN_REVIEW_CHARS) {
      setError(`Paste at least ${MIN_REVIEW_CHARS} characters to review.`);
      return;
    }
    setLoading(true);
    try {
      const paid = tier === "paid" && !!token;
      if (!paid && !await confirmGoogleSend(settings.apiKey)) return;
      await announce(paid ? "elefant" : "google");
      const response = await reviewText(text, { tier, token, apiKey: settings.apiKey, model: settings.model, instructions });
      setResult(response);
      if (tier === "free") addToLocalHistory({ type: "review", summary: response.summary });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Review failed");
    } finally {
      setLoading(false);
    }
  }

  return (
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

      <button
        onClick={handleReview}
        disabled={loading || !canReview}
        className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2.5 text-xs font-medium text-primary-foreground dark:text-primary shadow-sm transition-colors hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {loading ? <><BreathMark pending size="sm" />Reviewing...</> : "Review Text"}
      </button>

      {!canReview && (
        <button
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
  );
}
