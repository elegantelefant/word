// ABOUTME: Review panel — select text in Word, send for AI review, display results.
// ABOUTME: Free tier uses ADK-JS + Gemini in-browser; paid tier uses Elefant API with job polling.

import { BreathMark } from "@/components/BreathMark";
import { useEffect, useRef, useState } from "react";
import { useSettings } from "@/store/settings";
import { useAuth } from "@/store/auth";
import { useUI } from "@/store/ui";
import {
  listPlaybooks,
  reviewFree,
  reviewPaid,
  type FreeReviewResponse,
  type PlaybookSummary,
  type PollProgress,
} from "@/api/review";
import type { ReviewIssue, ReviewResponse, Tier } from "@/types/api";
import { getSelectedText, getDocumentBody, insertText, selectText, addReviewComment, applyReviewChange, isOfficeReady } from "@/lib/office";
import { addToLocalHistory } from "@/lib/history";
import { ApiError } from "@/api/client";
import { isPlanLimit } from "@/lib/plan-features";
import { PRICING_URL, useUpsell } from "@/store/upsell";
import { useSendNotice } from "@/components/SendNotice";
import { useGoogleNotice } from "@/components/GoogleNotice";
import { fallbackNote } from "@/lib/models";

const ELAPSED_TICK_MS = 1_000;
const CUSTOM_PERSPECTIVE = "__custom__";

const PERSPECTIVE_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Default (auto)" },
  { value: "__neutral__", label: "Neutral (balanced)" },
  { value: "Buyer", label: "Buyer" },
  { value: "Seller", label: "Seller" },
  { value: "Customer", label: "Customer" },
  { value: "Vendor", label: "Vendor" },
  { value: "Disclosing Party", label: "Disclosing Party" },
  { value: "Receiving Party", label: "Receiving Party" },
  { value: "Landlord", label: "Landlord" },
  { value: "Tenant", label: "Tenant" },
  { value: "Licensor", label: "Licensor" },
  { value: "Licensee", label: "Licensee" },
  { value: "Employer", label: "Employer" },
  { value: "Employee", label: "Employee" },
  { value: CUSTOM_PERSPECTIVE, label: "Other party..." },
];

function formatElapsed(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${String(rem).padStart(2, "0")}s`;
}

function formatProgressStatus(elapsedSeconds: number, progress: PollProgress | null): string {
  const displaySeconds = Math.max(elapsedSeconds, Math.floor((progress?.elapsedMs ?? 0) / 1000));
  const elapsed = formatElapsed(displaySeconds);
  if (progress?.message) return `${progress.message} (${elapsed})`;
  if (progress?.status === "queued") return `Queued (${elapsed})`;
  if (progress?.status === "running") return `In progress (${elapsed})`;
  return `Elapsed: ${elapsed}`;
}

type ReviewIssueView = ReviewIssue & { suggestion?: string };
// `note` says which model answered when the chosen one was busy (free tier only).
export type ReviewView = Omit<ReviewResponse, "issues"> & { issues?: ReviewIssueView[]; note?: string | null };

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
    playbookId,
    perspective,
    onProgress,
  }: {
    tier: Tier;
    token: string | null;
    apiKey: string;
    model: string;
    instructions: string;
    playbookId?: string;
    perspective?: string;
    onProgress?: (progress: PollProgress) => void;
  },
  signal?: AbortSignal,
): Promise<ReviewView> {
  if (tier === "paid" && token) {
    const context = playbookId ? { playbook_id: playbookId } : undefined;
    const options = perspective || signal || onProgress
      ? { perspective: perspective || undefined, signal, onProgress }
      : undefined;
    return reviewPaid(text, token, instructions || undefined, context, options);
  }
  return freeReviewView(await reviewFree(text, apiKey, model, instructions || undefined, signal), model);
}

/** Shared Word document action wiring for ReviewPanel and HistoryPanel. */
export function useReviewDocumentActions(setError: (error: string | null) => void) {
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const actionPending = useRef(false);
  const inOffice = isOfficeReady();

  async function handleInsert(text: string): Promise<boolean> {
    if (!isOfficeReady()) return false;
    setError(null);
    try {
      await insertText(text);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to insert text");
      return false;
    }
  }

  async function handleSelect(text: string, fallback?: string) {
    if (!isOfficeReady()) return;
    setError(null);
    try {
      const found = await selectText(text) || (fallback && fallback !== text ? await selectText(fallback) : false);
      if (!found) setError("This text could not be found in the document.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to select text");
    }
  }

  async function handleFindingAction(quote: string, text: string, action: "comment" | "apply") {
    if (!isOfficeReady() || actionPending.current) return;
    actionPending.current = true;
    setActing(true);
    setError(null);
    setActionStatus(null);
    try {
      if (action === "comment") {
        const outcome = await addReviewComment(quote, text);
        if (outcome === "not-found") setError("This text could not be found in the document.");
        else setActionStatus(outcome === "added" ? "Comment added." : "Comments are unavailable in this document. The quoted text is selected; use the finding above.");
      } else if (await applyReviewChange(quote, text)) {
        setActionStatus("Change applied with Track Changes.");
      } else setError("This text could not be found in the document.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Document action failed");
    } finally {
      actionPending.current = false;
      setActing(false);
    }
  }

  const props: DocumentActions = {
    onInsert: inOffice ? handleInsert : undefined,
    onSelect: inOffice ? handleSelect : undefined,
    onComment: inOffice ? (quote, text) => { void handleFindingAction(quote, text, "comment"); } : undefined,
    onApply: inOffice ? (quote, text) => { void handleFindingAction(quote, text, "apply"); } : undefined,
    acting,
  };

  return {
    inOffice,
    acting,
    actionStatus,
    clearActionStatus: () => setActionStatus(null),
    props,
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
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [pollProgress, setPollProgress] = useState<PollProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const docActions = useReviewDocumentActions(setError);
  const [planLimit, setPlanLimit] = useState(false);
  const upsell = useUpsell();
  const announce = useSendNotice();
  const { confirmGoogleSend, googleNotice } = useGoogleNotice();
  const [result, setResult] = useState<ReviewView | null>(null);
  // Set while a review runs: Cancel aborts it (#111, #188).
  const cancel = useRef<AbortController | null>(null);
  const [cancellable, setCancellable] = useState(false);

  const paid = tier === "paid" && !!token;
  const canReview = tier === "paid" ? !!token : !!settings.apiKey;
  const inOffice = docActions.inOffice;

  useEffect(() => {
    if (!paid || !token) {
      setPlaybooks([]);
      setPlaybookId("");
      return;
    }
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const items = await listPlaybooks(token, controller.signal);
        if (!active) return;
        setPlaybooks((prev) => (prev.length === 0 && items.length === 0 ? prev : items));
        setPlaybookId((current) => (current && !items.some((p) => p.id === current) ? "" : current));
      } catch {
        if (active) setPlaybooks((prev) => (prev.length === 0 ? prev : []));
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [paid, token]);

  useEffect(() => {
    if (!loading) {
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [loading]);

  async function handleReview() {
    setLoading(true);
    setError(null);
    setPlanLimit(false);
    setPollProgress(null);
    setElapsedSeconds(0);
    docActions.clearActionStatus();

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

      if (!paid && !await confirmGoogleSend(settings.apiKey)) return;
      await announce(paid ? "elefant" : "google");
      cancel.current = new AbortController();
      setCancellable(true);

      const effectivePerspective = perspective === CUSTOM_PERSPECTIVE
        ? customPerspective.trim()
        : perspective;

      const response = await reviewText(
        text,
        {
          tier,
          token,
          apiKey: settings.apiKey,
          model: settings.model,
          instructions,
          playbookId: paid ? playbookId || undefined : undefined,
          perspective: paid ? effectivePerspective || undefined : undefined,
          onProgress: paid ? setPollProgress : undefined,
        },
        cancel.current.signal,
      );

      setResult(response);

      if (tier === "free") {
        addToLocalHistory({ type: "review", summary: response.summary });
      }
    } catch (err) {
      if (cancel.current?.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Review failed");
      // Out of allowance or credits, or not in the plan: the one place a plans link is useful (#98).
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      cancel.current = null;
      setCancellable(false);
      setLoading(false);
      setPollProgress(null);
    }
  }

  const showElapsed = loading && (pollProgress !== null || elapsedSeconds > 0);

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

      {/* Paid Playbook & Perspective selectors */}
      {paid && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-[10px] font-medium text-muted-foreground">Playbook</span>
              <select
                aria-label="Playbook"
                value={playbookId}
                onChange={(e) => setPlaybookId(e.target.value)}
                disabled={loading}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50 disabled:opacity-50"
              >
                <option value="">None (general)</option>
                {playbooks.map((playbook) => (
                  <option key={playbook.id} value={playbook.id}>
                    {playbook.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] font-medium text-muted-foreground">Perspective</span>
              <select
                aria-label="Perspective"
                value={perspective}
                onChange={(e) => setPerspective(e.target.value)}
                disabled={loading}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50 disabled:opacity-50"
              >
                {PERSPECTIVE_OPTIONS.map((opt) => (
                  <option key={opt.value || "default"} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {perspective === CUSTOM_PERSPECTIVE && (
            <input
              type="text"
              value={customPerspective}
              onChange={(e) => setCustomPerspective(e.target.value)}
              disabled={loading}
              placeholder="Party name (e.g. Acme Corp, Lender)..."
              aria-label="Custom perspective"
              className="w-full rounded-md border border-border px-2.5 py-1.5 text-xs transition-colors focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring/50 disabled:opacity-50"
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
        disabled={loading || docActions.acting || !canReview}
        className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2.5 text-xs font-medium text-primary-foreground dark:text-primary shadow-sm transition-colors hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {loading ? <><BreathMark pending size="sm" />Reviewing...</> : "Review Document"}
      </button>

      {showElapsed && (
        <p role="status" className="text-xs text-muted-foreground">
          {formatProgressStatus(elapsedSeconds, pollProgress)}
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
      {docActions.actionStatus && <p role="status" className="text-xs text-muted-foreground">{docActions.actionStatus}</p>}
      {result && <ReviewResults result={result} {...docActions.props} />}
    </div>
  );
}

/** Callbacks expose document actions only in hosts with a document. */
type DocumentActions = {
  onInsert?: (text: string) => void | boolean | Promise<void | boolean>;
  onSelect?: (text: string, fallback?: string) => void;
  onComment?: (quote: string, comment: string) => void;
  onApply?: (quote: string, replacement: string) => void;
  acting?: boolean;
};

export function ReviewResults({ result, ...actions }: { result: ReviewView } & DocumentActions) {
  const [insertedKeys, setInsertedKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setInsertedKeys(new Set());
  }, [result]);

  function makeInsert(key: string) {
    if (!actions.onInsert) return undefined;
    const insert = actions.onInsert;
    return async (text: string) => {
      try {
        const outcome = await insert(text);
        if (outcome !== false) {
          setInsertedKeys((prev) => {
            const next = new Set(prev);
            next.add(key);
            return next;
          });
        }
      } catch {
        // Caller reports insertion errors; leave button unmarked.
      }
    };
  }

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
          {result.issues.map((issue, i) => {
            const key = `issue-${i}`;
            return (
              <IssueCard
                key={key}
                issue={issue}
                {...actions}
                onInsert={makeInsert(key)}
                inserted={insertedKeys.has(key)}
              />
            );
          })}
        </div>
      )}
      {result.clauseDeviations && result.clauseDeviations.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-muted-foreground">Clause deviations ({result.clauseDeviations.length})</h4>
          {result.clauseDeviations.map((deviation, i) => {
            const key = `deviation-${i}`;
            return (
              <IssueCard
                key={key}
                issue={{
                  title: deviation.clauseName,
                  targetQuote: deviation.documentLanguage,
                  severity: deviation.severity,
                  recommendation: deviation.recommendation,
                  explanation: deviation.rationale,
                  replacement: deviation.suggestedText,
                  sourceFilename: deviation.sourceFilename,
                }}
                {...actions}
                onInsert={makeInsert(key)}
                inserted={insertedKeys.has(key)}
              >
                {deviation.savedClauseName && <p className="mt-1 text-xs text-muted-foreground">{deviation.savedClauseName}</p>}
                {deviation.savedPosition && <p className="whitespace-pre-wrap text-xs text-muted-foreground">{deviation.savedPosition}</p>}
              </IssueCard>
            );
          })}
        </div>
      )}
    </div>
  );
}

function IssueCard({
  issue,
  onInsert,
  onSelect,
  onComment,
  onApply,
  acting,
  inserted = false,
  children,
}: {
  issue: ReviewIssueView;
  inserted?: boolean;
  children?: React.ReactNode;
} & DocumentActions) {
  const category = issue.category || "other";
  const suggestion = issue.replacement || issue.suggestion;
  const comment = [issue.title, issue.description, issue.explanation, suggestion || issue.recommendation].filter(Boolean).join("\n\n");
  const selectPrimary = issue.targetQuote || issue.clauseReference;
  const selectFallback = issue.targetQuote && issue.clauseReference ? issue.clauseReference : undefined;

  function triggerSelect() {
    if (!onSelect || !selectPrimary) return;
    if (selectFallback) onSelect(selectPrimary, selectFallback);
    else onSelect(selectPrimary);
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
        <div className="flex items-center gap-1.5">
          <p className="text-[10px] italic text-muted-foreground">"{issue.clauseReference}"</p>
          {!issue.targetQuote && onSelect && (
            <button type="button" onClick={triggerSelect} className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent/15">
              Show in document
            </button>
          )}
        </div>
      )}
      {issue.targetQuote && (
        <div className="mt-1 space-y-1">
          <p className="whitespace-pre-wrap text-xs italic text-muted-foreground">{issue.targetQuote}</p>
          {onSelect && (
            <button type="button" onClick={triggerSelect} className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent/15">
              Show in document
            </button>
          )}
          {onComment && comment && (
            <button type="button" disabled={acting} onClick={() => onComment(issue.targetQuote!, comment)} className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent/15 disabled:opacity-50">
              Add comment
            </button>
          )}
          {onApply && suggestion && (
            <button type="button" disabled={acting} onClick={() => onApply(issue.targetQuote!, suggestion)} className="rounded bg-success/10 px-1.5 py-0.5 text-[10px] text-success hover:text-foreground disabled:opacity-50">
              Apply with Track Changes
            </button>
          )}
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
          {onInsert && (
            <button
              type="button"
              onClick={() => { void onInsert(suggestion); }}
              disabled={acting}
              className="shrink-0 rounded bg-success/10 px-1.5 py-0.5 text-[10px] text-success hover:text-foreground disabled:opacity-50"
            >
              {inserted ? "Inserted ✓" : "Insert"}
            </button>
          )}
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
