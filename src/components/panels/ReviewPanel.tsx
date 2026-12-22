// ABOUTME: Review panel — select text in Word, send for AI review, display results.
// ABOUTME: Free tier uses ADK-JS + Gemini in-browser; paid tier uses Elefant API with job polling, playbooks, and perspective.

import { BreathMark } from "@/components/BreathMark";
import { AiDisclaimer } from "@/components/AiDisclaimer";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings } from "@/store/settings";
import { useAuth } from "@/store/auth";
import { useUI } from "@/store/ui";
import * as reviewApi from "@/api/review";
import type { FreeReviewResponse, PlaybookSummary } from "@/api/review";
import type { ReviewIssue, ReviewRequest, ReviewResponse, Tier } from "@/types/api";
import { getSelectedText, getDocumentBody, insertText, selectText, addReviewComment, applyReviewChange, isOfficeReady } from "@/lib/office";
import { addToLocalHistory } from "@/lib/history";
import { ApiError } from "@/api/client";
import { isPlanLimit } from "@/lib/plan-features";
import { PRICING_URL, useUpsell } from "@/store/upsell";
import { useSendNotice } from "@/components/SendNotice";
import { useGoogleNotice } from "@/components/GoogleNotice";
import { fallbackNote } from "@/lib/models";

type ReviewIssueView = ReviewIssue & { suggestion?: string };
// `note` says which model answered when the chosen one was busy (free tier only).
export type ReviewView = Omit<ReviewResponse, "issues"> & { issues?: ReviewIssueView[]; note?: string | null };

const PERSPECTIVE_OPTIONS = [
  { value: "", label: "Auto (no side assumed)" },
  { value: "__neutral__", label: "Neutral (balanced)" },
  { value: "Buyer", label: "Buyer" },
  { value: "Seller", label: "Seller" },
  { value: "Customer", label: "Customer" },
  { value: "Vendor", label: "Vendor" },
  { value: "Landlord", label: "Landlord" },
  { value: "Tenant", label: "Tenant" },
  { value: "__custom__", label: "Custom..." },
] as const;

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

function freeReviewView(result: FreeReviewResponse, model: string): ReviewView {
  return {
    note: fallbackNote(model, result.answeredBy),
    summary: result.summary,
    issues: result.issues.map((issue) => ({
      category: issue.kind ?? "other",
      severity: "",
      recommendation: "",
      targetQuote: issue.location || undefined,
      sourceFilename: "",
      description: issue.message,
      explanation: "",
      suggestion: issue.suggestion || undefined,
    })),
  };
}

/** Runs one review on the tier's service: Elefant when signed in to Pro, the user's Gemini key otherwise. */
export async function reviewText(
  text: string,
  {
    tier,
    token,
    apiKey,
    model,
    instructions,
    context,
    perspective,
    onProgress,
  }: {
    tier: Tier;
    token: string | null;
    apiKey: string;
    model: string;
    instructions: string;
    context?: ReviewRequest["context"];
    perspective?: ReviewRequest["perspective"];
    onProgress?: (elapsedMs: number) => void;
  },
  signal?: AbortSignal,
): Promise<ReviewView> {
  if (tier === "paid" && token) {
    const hasOptions = context !== undefined || perspective !== undefined || signal !== undefined || onProgress !== undefined;
    return hasOptions
      ? reviewApi.reviewPaid(text, token, instructions || undefined, context, { perspective, signal, onProgress })
      : reviewApi.reviewPaid(text, token, instructions || undefined);
  }
  return freeReviewView(await reviewApi.reviewFree(text, apiKey, model, instructions || undefined, signal), model);
}

function getListPlaybooks(): ((token: string, signal?: AbortSignal) => Promise<PlaybookSummary[]>) | null {
  try {
    const fn = reviewApi.listPlaybooks;
    return typeof fn === "function" ? fn : null;
  } catch {
    return null;
  }
}

/** Shared Word document action handlers for ReviewResults across Review, History, and Full Analysis panels. */
export function useDocumentReviewActions(onError: (message: string | null) => void) {
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const actionPending = useRef(false);

  const handleInsert = useCallback(async (text: string): Promise<boolean> => {
    if (!isOfficeReady()) return false;
    onError(null);
    try {
      await insertText(text);
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to insert text");
      return false;
    }
  }, [onError]);

  const handleSelect = useCallback(async (text: string): Promise<boolean> => {
    if (!isOfficeReady()) return false;
    onError(null);
    try {
      if (!await selectText(text)) {
        onError("This text could not be found in the document.");
        return false;
      }
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to select text");
      return false;
    }
  }, [onError]);

  const handleFindingAction = useCallback(async (quote: string, text: string, action: "comment" | "apply"): Promise<boolean> => {
    if (!isOfficeReady() || actionPending.current) return false;
    actionPending.current = true;
    setActing(true);
    onError(null);
    setActionStatus(null);
    try {
      if (action === "comment") {
        const outcome = await addReviewComment(quote, text);
        if (outcome === "not-found") {
          onError("This text could not be found in the document.");
          return false;
        }
        setActionStatus(outcome === "added" ? "Comment added." : "Comments are unavailable in this document. The quoted text is selected; use the finding above.");
        return true;
      }
      if (await applyReviewChange(quote, text)) {
        setActionStatus("Change applied with Track Changes.");
        return true;
      }
      onError("This text could not be found in the document.");
      return false;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Document action failed");
      return false;
    } finally {
      actionPending.current = false;
      setActing(false);
    }
  }, [onError]);

  const handleComment = useCallback((quote: string, text: string) => handleFindingAction(quote, text, "comment"), [handleFindingAction]);
  const handleApply = useCallback((quote: string, text: string) => handleFindingAction(quote, text, "apply"), [handleFindingAction]);
  const clearActionStatus = useCallback(() => setActionStatus(null), []);

  return {
    acting,
    actionStatus,
    clearActionStatus,
    handleInsert,
    handleSelect,
    handleComment,
    handleApply,
  };
}

type Scope = "selection" | "document";

// category is a freeform string per the contract (ReviewIssueResult.category), not a
// closed enum — known values get a color, anything else falls back to gray.
const CATEGORY_COLORS: Record<string, string> = {
  risk: "bg-destructive/15 text-destructive",
  ambiguity: "bg-warning/15 text-foreground",
  missing: "bg-warning/15 text-foreground",
  style: "bg-info/15 text-info",
  other: "bg-muted text-muted-foreground",
};

function categoryColor(category: string): string {
  return CATEGORY_COLORS[category] ?? "bg-muted text-muted-foreground";
}

export function ReviewPanel() {
  const { settings } = useSettings();
  const { tier, token } = useAuth();
  const { openSettings } = useUI();
  const [scope, setScope] = useState<Scope>("selection");
  const [instructions, setInstructions] = useState("");
  const [playbooks, setPlaybooks] = useState<PlaybookSummary[]>([]);
  const [playbookId, setPlaybookId] = useState("");
  const [perspective, setPerspective] = useState("");
  const [customPerspective, setCustomPerspective] = useState("");
  const [loading, setLoading] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const upsell = useUpsell();
  const announce = useSendNotice();
  const { confirmGoogleSend, googleNotice } = useGoogleNotice();
  const [result, setResult] = useState<ReviewView | null>(null);
  const [resultKey, setResultKey] = useState(0);
  // Set while any review (free or paid) runs: Cancel aborts it and requests server cancel for paid jobs.
  const cancel = useRef<AbortController | null>(null);
  const [cancellable, setCancellable] = useState(false);

  const {
    acting,
    actionStatus,
    clearActionStatus,
    handleInsert,
    handleSelect,
    handleComment,
    handleApply,
  } = useDocumentReviewActions(setError);

  const isPaid = tier === "paid" && !!token;
  const canReview = tier === "paid" ? !!token : !!settings.apiKey;
  const inOffice = isOfficeReady();

  useEffect(() => {
    const fetchPlaybooks = getListPlaybooks();
    if (!isPaid || !token || !fetchPlaybooks) {
      setPlaybooks([]);
      setPlaybookId("");
      return;
    }
    const controller = new AbortController();
    let active = true;
    void fetchPlaybooks(token, controller.signal).then((items) => {
      if (!active) return;
      setPlaybooks(items);
      setPlaybookId((prev) => (prev && items.some((pb) => pb.id === prev) ? prev : ""));
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [isPaid, token]);

  async function handleReview() {
    setLoading(true);
    setError(null);
    setPlanLimit(false);
    clearActionStatus();
    setElapsedMs(0);

    let elapsedTimer: ReturnType<typeof setInterval> | null = null;
    try {
      const text = inOffice
        ? scope === "selection"
          ? await getSelectedText()
          : await getDocumentBody()
        : "";

      if (!text || text.trim().length < 10) {
        setError(
          inOffice
            ? scope === "selection"
              ? "Please select some text in your document (at least 10 characters)."
              : "This document doesn't have enough text to review (at least 10 characters)."
            : "This feature requires Microsoft Word. Open this add-in from within Word to review documents.",
        );
        return;
      }

      const paid = tier === "paid" && !!token;
      if (!paid && !await confirmGoogleSend(settings.apiKey)) return;
      await announce(paid ? "elefant" : "google");

      const controller = new AbortController();
      cancel.current = controller;
      setCancellable(true);

      const startedAt = Date.now();
      if (paid) {
        elapsedTimer = setInterval(() => {
          setElapsedMs((prev) => Math.max(prev, Date.now() - startedAt));
        }, 1_000);
      }

      const resolvedPerspective = perspective === "__custom__"
        ? (customPerspective.trim() || undefined)
        : (perspective || undefined);
      const resolvedContext = playbookId ? { playbook_id: playbookId } : undefined;

      const response = await reviewText(
        text,
        {
          tier,
          token,
          apiKey: settings.apiKey,
          model: settings.model,
          instructions,
          ...(paid ? {
            context: resolvedContext,
            perspective: resolvedPerspective,
            onProgress: (ms: number) => setElapsedMs((prev) => Math.max(prev, ms)),
          } : {}),
        },
        controller.signal,
      );

      setResult(response);
      setResultKey((prev) => prev + 1);

      if (tier === "free") {
        addToLocalHistory({ type: "review", summary: response.summary });
      }
    } catch (err) {
      if (cancel.current?.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Review failed");
      // Out of allowance or credits, or not in the plan: the one place a plans link is useful (#98).
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (elapsedTimer) clearInterval(elapsedTimer);
      cancel.current = null;
      setCancellable(false);
      setLoading(false);
      setElapsedMs(0);
    }
  }

  return (
    <div className="space-y-3">
      {googleNotice}
      {!canReview && !result && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          AI-powered legal document review. Select text in Word and get instant analysis of risks, ambiguities, and missing clauses.
        </p>
      )}

      {/* Scope selector */}
      <div className="flex gap-2">
        <ScopeButton active={scope === "selection"} onClick={() => { setScope("selection"); setError(null); }}>
          Selection
        </ScopeButton>
        <ScopeButton active={scope === "document"} onClick={() => { setScope("document"); setError(null); }}>
          Full Document
        </ScopeButton>
      </div>

      {/* Paid Playbook & Perspective controls */}
      {isPaid && (
        <div className="space-y-2">
          {playbooks.length > 0 && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-muted-foreground">Playbook</span>
              <select
                aria-label="Playbook"
                value={playbookId}
                onChange={(e) => setPlaybookId(e.target.value)}
                disabled={loading}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50 disabled:opacity-50"
              >
                <option value="">None (general review)</option>
                {playbooks.map((pb) => (
                  <option key={pb.id} value={pb.id}>{pb.name}</option>
                ))}
              </select>
            </label>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-muted-foreground">Perspective</span>
            <select
              aria-label="Perspective"
              value={perspective}
              onChange={(e) => setPerspective(e.target.value)}
              disabled={loading}
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50 disabled:opacity-50"
            >
              {PERSPECTIVE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          {perspective === "__custom__" && (
            <input
              type="text"
              aria-label="Custom perspective"
              value={customPerspective}
              onChange={(e) => setCustomPerspective(e.target.value)}
              disabled={loading}
              placeholder="e.g. Licensee, Acme Corp"
              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50 disabled:opacity-50"
            />
          )}
        </div>
      )}

      {/* Instructions */}
      <textarea
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        placeholder="Review instructions (optional)..."
        aria-label="Review instructions (optional)"
        rows={2}
        className="w-full resize-none rounded-md border border-border px-2.5 py-2 text-xs transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50"
      />

      {/* Review button */}
      <button
        onClick={handleReview}
        disabled={loading || acting || !canReview}
        className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2.5 text-xs font-medium text-primary-foreground dark:text-primary shadow-sm transition-colors hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {loading ? <><BreathMark pending size="sm" />Reviewing...</> : "Review Document"}
      </button>

      {loading && elapsedMs >= 1_000 && (
        <p role="status" className="text-xs text-muted-foreground">
          Elapsed: {formatElapsed(elapsedMs)}
        </p>
      )}

      {cancellable && (
        <button
          onClick={() => cancel.current?.abort()}
          className="w-full rounded-md border border-input px-3 py-2 text-xs text-foreground transition-colors hover:bg-muted"
        >
          Cancel
        </button>
      )}

      {!canReview && (
        <button
          onClick={openSettings}
          className="w-full rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-warning/15"
        >
          {tier === "free"
            ? "Add your Gemini API key in Settings to get started \u2192"
            : "Sign in to your Elefant account to review \u2192"}
        </button>
      )}

      {/* Error */}
      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
          <span className="flex-1">
            {error}
            {upsell && planLimit && (
              <>
                {" "}
                <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
                  See plans
                </a>
              </>
            )}
          </span>
          <button
            onClick={() => setError(null)}
            className="shrink-0 text-destructive transition-colors hover:text-foreground"
            aria-label="Dismiss error"
          >
            &times;
          </button>
        </div>
      )}

      {/* Results */}
      {actionStatus && <p role="status" className="text-xs text-muted-foreground">{actionStatus}</p>}
      {result && (
        <>
          <ReviewResults
            key={resultKey}
            result={result}
            onInsert={inOffice ? handleInsert : undefined}
            onSelect={inOffice ? handleSelect : undefined}
            onComment={inOffice ? handleComment : undefined}
            onApply={inOffice ? handleApply : undefined}
            acting={acting}
          />
          <AiDisclaimer />
        </>
      )}
    </div>
  );
}

/** Callbacks expose document actions only in hosts with a document. */
type DocumentActions = {
  onInsert?: (text: string) => void | boolean | Promise<void | boolean>;
  onSelect?: (text: string) => void | boolean | Promise<void | boolean>;
  onComment?: (quote: string, comment: string) => void | boolean | Promise<void | boolean>;
  onApply?: (quote: string, replacement: string) => void | boolean | Promise<void | boolean>;
  acting?: boolean;
};

export function ReviewResults({ result, ...actions }: { result: ReviewView } & DocumentActions) {
  return (
    <div className="space-y-3">
      {result.note && <p className="text-xs text-muted-foreground">{result.note}</p>}
      <div className="rounded-md border border-border bg-card p-2.5">
        <h4 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Summary</h4>
        <p className="text-xs leading-relaxed text-foreground">{result.summary}</p>
      </div>

      {result.issues && result.issues.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-muted-foreground">Issues ({result.issues.length})</h4>
          {result.issues.map((issue, i) => (
            <IssueCard key={i} issue={issue} {...actions} />
          ))}
        </div>
      )}
      {result.clauseDeviations && result.clauseDeviations.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-muted-foreground">Clause deviations ({result.clauseDeviations.length})</h4>
          {result.clauseDeviations.map((deviation, i) => (
            <IssueCard key={i} issue={{
              title: deviation.clauseName,
              targetQuote: deviation.documentLanguage,
              severity: deviation.severity,
              recommendation: deviation.recommendation,
              explanation: deviation.rationale,
              replacement: deviation.suggestedText,
              sourceFilename: deviation.sourceFilename,
            }} {...actions}>
              {deviation.savedClauseName && <p className="mt-1 text-xs text-muted-foreground">{deviation.savedClauseName}</p>}
              {deviation.savedPosition && <p className="whitespace-pre-wrap text-xs text-muted-foreground">{deviation.savedPosition}</p>}
            </IssueCard>
          ))}
        </div>
      )}
    </div>
  );
}

function IssueCard({ issue, onInsert, onSelect, onComment, onApply, acting, children }: { issue: ReviewIssueView; children?: React.ReactNode } & DocumentActions) {
  const [inserted, setInserted] = useState(false);
  const category = issue.category || "other";
  const suggestion = issue.replacement || issue.suggestion;
  const comment = [issue.title, issue.description, issue.explanation, suggestion || issue.recommendation].filter(Boolean).join("\n\n");

  async function triggerInsert() {
    if (!onInsert || !suggestion) return;
    const ok = await onInsert(suggestion);
    if (ok !== false) setInserted(true);
  }

  async function triggerApply() {
    if (!onApply || !issue.targetQuote || !suggestion) return;
    const ok = await onApply(issue.targetQuote, suggestion);
    if (ok !== false) setInserted(true);
  }

  return (
    <div className="rounded-md border border-border p-2.5">
      <div className="mb-1 flex items-start gap-1.5">
        <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${categoryColor(category)}`}>
          {category}
        </span>
        {issue.severity && (
          <span className="inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {issue.severity}
          </span>
        )}
        <div className="flex-1 text-xs text-foreground">
          {issue.title && <h5 className="font-semibold">{issue.title}</h5>}
          {issue.description && <p>{issue.description}</p>}
        </div>
      </div>
      {issue.clauseReference && (
        !issue.targetQuote && onSelect ? (
          <button
            type="button"
            onClick={() => { void onSelect(issue.clauseReference!); }}
            className="text-left text-[10px] italic text-link underline-offset-2 hover:underline"
          >
            "{issue.clauseReference}"
          </button>
        ) : (
          <p className="text-[10px] italic text-muted-foreground">"{issue.clauseReference}"</p>
        )
      )}
      {issue.targetQuote && (
        <div className="mt-1 space-y-1">
          <p className="whitespace-pre-wrap text-xs italic text-muted-foreground">{issue.targetQuote}</p>
          <div className="flex flex-wrap items-center gap-1">
            {onSelect && (
              <button type="button" onClick={() => { void onSelect(issue.targetQuote!); }} className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent/15">
                Show in document
              </button>
            )}
            {onComment && comment && (
              <button type="button" disabled={acting} onClick={() => { void onComment(issue.targetQuote!, comment); }} className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent/15 disabled:opacity-50">
                Add comment
              </button>
            )}
            {onApply && suggestion && (
              <button type="button" disabled={acting} onClick={() => { void triggerApply(); }} className="rounded bg-success/10 px-1.5 py-0.5 text-[10px] text-success hover:text-foreground disabled:opacity-50">
                Apply with Track Changes
              </button>
            )}
          </div>
        </div>
      )}
      {issue.explanation && <p className="mt-1 text-xs text-muted-foreground">{issue.explanation}</p>}
      {issue.sourceFilename && <p className="text-[10px] text-muted-foreground">{issue.sourceFilename}</p>}
      {children}
      {/* Recommendations describe a verdict; replacement text and BYOK suggestions are insertable. */}
      {issue.recommendation && (
        <span className="mt-1.5 inline-block rounded bg-success/10 px-1.5 py-0.5 text-[10px] font-medium uppercase text-success">
          {issue.recommendation}
        </span>
      )}
      {suggestion && (
        <div className="mt-1.5 flex items-start gap-1">
          <p className="flex-1 text-xs text-success">{suggestion}</p>
          <div className="flex shrink-0 items-center gap-1">
            {inserted && (
              <span className="inline-block rounded bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success">
                Inserted ✓
              </span>
            )}
            {onInsert && (
              <button
                type="button"
                onClick={() => { void triggerInsert(); }}
                disabled={acting}
                className="shrink-0 rounded bg-success/10 px-1.5 py-0.5 text-[10px] text-success hover:text-foreground disabled:opacity-50"
              >
                Insert
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ScopeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
        active ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground hover:bg-input"
      }`}
    >
      {children}
    </button>
  );
}
