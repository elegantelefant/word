// ABOUTME: Full Analysis panel — fires parallel review + research jobs.
// ABOUTME: Paid-only "nuclear option" for comprehensive document analysis with Word document actions.

import { BreathMark } from "@/components/BreathMark";
import { useState, useRef } from "react";
import { useAuth } from "@/store/auth";
import { UpgradePrompt } from "@/components/UpgradePrompt";
import { runFullAnalysis } from "@/api/review";
import type { FullAnalysisResult } from "@/api/review";
import { getSelectedText, getDocumentBody, isOfficeReady } from "@/lib/office";
import { ReviewResults, useDocumentReviewActions } from "./ReviewPanel";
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
  const [resultKey, setResultKey] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const announce = useSendNotice();
  const inOffice = isOfficeReady();

  const {
    acting,
    actionStatus,
    clearActionStatus,
    handleInsert,
    handleSelect,
    handleComment,
    handleApply,
  } = useDocumentReviewActions(setError);

  async function handleAnalyze() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStatus("running");
    setError(null);
    clearActionStatus();

    try {
      const text = inOffice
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
      setResultKey((prev) => prev + 1);
      setStatus("done");
    } catch (err) {
      if (controller.signal.aborted) {
        setStatus(result ? "done" : "idle");
        return;
      }
      setError(err instanceof Error ? err.message : "Analysis failed");
      setStatus("error");
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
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
        disabled={status === "running" || acting}
        className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        {status === "running" ? <><BreathMark pending size="sm" />Analyzing...</> : "Run Full Analysis"}
      </button>

      {status === "running" && (
        <button
          type="button"
          onClick={() => abortRef.current?.abort()}
          className="w-full rounded-md border border-input px-3 py-2 text-xs text-foreground transition-colors hover:bg-muted"
        >
          Cancel
        </button>
      )}

      {error && <div role="alert" className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{error}</div>}
      {actionStatus && <p role="status" className="text-xs text-muted-foreground">{actionStatus}</p>}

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
              <ReviewResults
                key={resultKey}
                result={result.review}
                onInsert={inOffice ? handleInsert : undefined}
                onSelect={inOffice ? handleSelect : undefined}
                onComment={inOffice ? handleComment : undefined}
                onApply={inOffice ? handleApply : undefined}
                acting={acting}
              />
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
