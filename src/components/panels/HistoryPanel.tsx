// ABOUTME: History panel — shows past activity (local for free, API for paid).
// ABOUTME: Free tier stores reviews in localStorage; paid tier fetches from API and wires Word document actions.

import { BreathMark } from "@/components/BreathMark";
import { useState, useCallback } from "react";
import { useAuth } from "@/store/auth";
import { getJobResult, listJobs } from "@/api/jobs";
import { getLocalHistory } from "@/lib/history";
import type { LocalHistoryItem } from "@/lib/history";
import { ReviewResults, useDocumentReviewActions } from "./ReviewPanel";
import { isOfficeReady } from "@/lib/office";
import type { Job, JobResult } from "@/types/api";
import { useRefreshOnActive } from "@/hooks/useRefreshOnActive";
import { useLatestRequest } from "@/hooks/useLatestRequest";

export function HistoryPanel({ active = true }: { active?: boolean }) {
  const { tier, token } = useAuth();

  return tier === "paid" && token
    ? <ApiHistory token={token} active={active} />
    : <LocalHistory active={active} />;
}

function LocalHistory({ active }: { active: boolean }) {
  const [items, setItems] = useState<LocalHistoryItem[]>([]);

  const refresh = useCallback(() => {
    setItems(getLocalHistory());
  }, []);

  useRefreshOnActive(active, refresh);

  if (items.length === 0) {
    return <EmptyState message="No review history yet. Run a review to get started." />;
  }

  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold text-muted-foreground">Local History</h4>
      {items.map((item) => (
        <div key={item.id} className="rounded border border-border p-2">
          <div className="flex items-start justify-between">
            <span className="text-xs font-medium text-foreground">{item.type}</span>
            <span className="text-[10px] text-muted-foreground">{formatDate(item.timestamp)}</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.summary}</p>
        </div>
      ))}
    </div>
  );
}

function ApiHistory({ token, active }: { token: string; active: boolean }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [opened, setOpened] = useState<{ id: string; type: string; result: JobResult["result"] } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const beginResult = useLatestRequest();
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

  async function openResult(job: Job) {
    const isLatest = beginResult();
    setOpening(job.id);
    setOpened(null);
    setError(null);
    clearActionStatus();
    try {
      const response = await getJobResult(job.id, token);
      if (!isLatest()) return;
      if (response.status !== "completed" || !response.result) {
        throw new Error("Result is not available yet.");
      }
      setOpened({ id: job.id, type: job.type, result: response.result });
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Failed to load result");
    } finally {
      if (isLatest()) setOpening(null);
    }
  }

  const begin = useLatestRequest();

  const refresh = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setError(null);

    try {
      const result = await listJobs(token);
      if (isLatest()) setJobs(result);
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : "Failed to load history");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [token, begin]);

  useRefreshOnActive(active, refresh, [token]);

  const header = (
    <div className="flex items-center justify-between">
      <h4 className="text-xs font-semibold text-muted-foreground">Activity Feed</h4>
      <button
        type="button"
        onClick={() => void refresh()}
        disabled={loading}
        aria-label="Refresh history"
        className="rounded px-2 py-1 text-xs font-medium text-foreground hover:bg-accent/10 disabled:opacity-50"
      >
        {loading ? <><BreathMark pending size="sm" />Refreshing...</> : "Refresh"}
      </button>
    </div>
  );

  if (jobs.length === 0) {
    return (
      <div className="space-y-2">
        {header}
        {loading ? (
          <p className="text-xs text-muted-foreground"><BreathMark pending size="sm" />Loading history...</p>
        ) : error ? (
          <p className="text-xs text-destructive">{error}</p>
        ) : (
          <EmptyState message="No jobs found in your account." />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {header}

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {actionStatus && <p role="status" className="text-xs text-muted-foreground">{actionStatus}</p>}

      {jobs.map((job) => (
        <div key={job.id} className="rounded border border-border p-2">
          <div className="flex items-start justify-between">
            <span className="text-xs font-medium text-foreground">{job.type}</span>
            <StatusBadge status={job.status} />
          </div>
          <div className="mt-0.5 flex gap-2 text-[10px] text-muted-foreground">
            <span>{formatDate(job.createdAt)}</span>
            {job.query && <span className="line-clamp-1">{job.query}</span>}
          </div>
          {job.status === "completed" && (job.type === "review" || job.type === "research") && (
            <button
              type="button"
              onClick={() => void openResult(job)}
              disabled={opening === job.id}
              className="mt-2 text-xs text-link hover:underline disabled:opacity-50"
            >
              {opening === job.id ? <><BreathMark pending size="sm" />Opening...</> : "Open"}
            </button>
          )}
          {opened?.id === job.id && opened.result && (
            <div className="mt-2">
              {opened.type === "review" ? (
                <ReviewResults
                  key={opened.id}
                  result={{ ...opened.result, summary: opened.result.summary ?? "" }}
                  onInsert={inOffice ? handleInsert : undefined}
                  onSelect={inOffice ? handleSelect : undefined}
                  onComment={inOffice ? handleComment : undefined}
                  onApply={inOffice ? handleApply : undefined}
                  acting={acting}
                />
              ) : typeof opened.result.report === "string" ? (
                <p className="whitespace-pre-wrap text-xs text-foreground">{opened.result.report}</p>
              ) : null}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    queued: "bg-muted text-muted-foreground",
    running: "bg-accent/15 text-accent",
    completed: "bg-success/10 text-success",
    failed: "bg-destructive/15 text-destructive",
  };
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${colors[status] ?? "bg-muted"}`}>
      {(status === "queued" || status === "running") && <BreathMark pending size="sm" />}
      {status}
    </span>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-12 text-center">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-1 text-border">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 8v4l2.5 2.5" />
      </svg>
      <p className="max-w-[200px] text-xs leading-relaxed text-muted-foreground">{message}</p>
    </div>
  );
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(
      new Date(iso),
    );
  } catch {
    return iso;
  }
}
