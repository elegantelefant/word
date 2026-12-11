// ABOUTME: Full Analysis panel — fires parallel review + research jobs.
// ABOUTME: Paid-only "nuclear option" for comprehensive document analysis.

import { BreathMark } from "@/components/BreathMark";
import { useState, useRef } from "react";
import { useAuth } from "@/store/auth";
import { UpgradePrompt } from "@/components/UpgradePrompt";
import { runFullAnalysis } from "@/api/review";
import type { FullAnalysisResult } from "@/api/review";
import { getSelectedText, getDocumentBody, insertText, isOfficeReady } from "@/lib/office";
import { ReviewResults } from "./ReviewPanel";
import { useSendNotice } from "@/components/SendNotice";

type AnalysisStatus = "idle" | "running" | "done" | "error";

export function FullAnalysisPanel() {
  const { tier, token } = useAuth();

  if (tier !== "paid" || !token) {
    return <UpgradePrompt feature="Full Analysis" />;
  }

  return <AnalysisContent token={token} />;
}

function AnalysisContent({ token }: { token: string }) {
  const [scope, setScope] = useState<"selection" | "document">("selection");
  const [status, setStatus] = useState<AnalysisStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FullAnalysisResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const announce = useSendNotice();

  async function handleAnalyze() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStatus("running");
    setError(null);
    setResult(null);

    try {
      const text = isOfficeReady()
        ? scope === "selection"
          ? await getSelectedText()
          : await getDocumentBody()
        : "";

      if (!text || text.trim().length < 10) {
        setError("Please select some text (at least 10 characters).");
        setStatus("error");
        return;
      }

      await announce("elefant");
      const analysisResult = await runFullAnalysis(text, token, controller.signal);
      setResult(analysisResult);
      setStatus("done");
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Analysis failed");
      setStatus("error");
    }
  }

  async function handleInsert(text: string) {
    if (!isOfficeReady()) return;
    try {
      await insertText(text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to insert text");
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Run comprehensive analysis: parallel review + research on your document.
      </p>

      <div className="flex gap-2">
        <button
          onClick={() => setScope("selection")}
          className={`rounded px-2 py-1 text-xs font-medium ${
            scope === "selection" ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground"
          }`}
        >
          Selection
        </button>
        <button
          onClick={() => setScope("document")}
          className={`rounded px-2 py-1 text-xs font-medium ${
            scope === "document" ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground"
          }`}
        >
          Full Document
        </button>
      </div>

      <button
        onClick={handleAnalyze}
        disabled={status === "running"}
        className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        {status === "running" ? <><BreathMark pending size="sm" />Analyzing...</> : "Run Full Analysis"}
      </button>

      {error && <div className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{error}</div>}

      {status === "done" && !result?.review?.issues?.length && !result?.research?.report && (
        <p className="rounded border border-border bg-card px-2 py-1.5 text-xs text-foreground">
          Analysis complete — no issues found.
        </p>
      )}

      {result && (
        <div className="space-y-3">
          {result.review && (
            <section className="rounded border border-border p-2">
              <h4 className="mb-1 text-xs font-semibold text-muted-foreground">Review Summary</h4>
              <ReviewResults result={result.review} onInsert={handleInsert} />
            </section>
          )}
          {result.research && (
            <section className="rounded border border-border p-2">
              <h4 className="mb-1 text-xs font-semibold text-muted-foreground">Research Report</h4>
              <p className="whitespace-pre-wrap text-xs text-foreground">{result.research.report}</p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
