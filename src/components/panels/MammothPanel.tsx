// ABOUTME: Mammoth panel — create and track legal requests from Word.
// ABOUTME: Paid-only; shows create form + request list with status tracking.

import { BreathMark } from "@/components/BreathMark";
import { useState, useCallback } from "react";
import { useAuth } from "@/store/auth";
import { ApiError } from "@/api/client";
import { UpgradePrompt } from "@/components/UpgradePrompt";
import {
  createLegalRequest,
  listLegalRequests,
  type LegalRequest,
  type RequestType,
  type RequestPriority,
} from "@/api/mammoth";
import { getSelectedText, insertText, isOfficeReady } from "@/lib/office";
import { useRefreshOnActive } from "@/hooks/useRefreshOnActive";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { planIncludes } from "@/lib/plan-features";

const MAMMOTH_NOT_ENABLED = "Mammoth deep research isn't switched on for your organisation yet. Email ping@elefant.legal with your organisation name and we'll enable it.";

const REQUEST_TYPES: { value: RequestType; label: string }[] = [
  { value: "review", label: "Review" },
  { value: "research", label: "Research" },
  { value: "draft", label: "Draft" },
  { value: "extraction", label: "Extraction" },
  { value: "analysis", label: "Analysis" },
];

const PRIORITIES: { value: RequestPriority; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  pending: "bg-warning/15 text-foreground",
  in_progress: "bg-info/15 text-info",
  completed: "bg-success/10 text-success",
  failed: "bg-destructive/15 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

export function MammothPanel({ active = true }: { active?: boolean }) {
  const { tier, token, user } = useAuth();

  if (tier !== "paid" || !token) {
    return <UpgradePrompt feature="Mammoth" />;
  }

  // No public plan includes Mammoth; it is switched on per organisation. Without it, already-lodged
  // matters stay readable (the server keeps GET open) and only lodging is hidden (#98, #44's copy).
  return <MammothContent token={token} active={active} canLodge={planIncludes(user, "mammoth")} />;
}

function MammothContent({ token, active, canLodge }: { token: string; active: boolean; canLodge: boolean }) {
  const [view, setView] = useState<"create" | "list">("list");
  const [requests, setRequests] = useState<LegalRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [created, setCreated] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const begin = useLatestRequest();

  const refresh = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setRefreshError(null);
    setError(null);

    try {
      const result = await listLegalRequests(token);
      if (isLatest()) setRequests(result);
    } catch (err) {
      if (isLatest()) setRefreshError(err instanceof Error ? err.message : "Failed to load requests");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [token, begin]);

  useRefreshOnActive(active, refresh, [token]);

  return (
    <div className="space-y-3">
      {/* View toggle */}
      <div className="flex gap-2">
        <button
          onClick={() => setView("list")}
          className={`rounded px-2 py-1 text-xs font-medium ${
            view === "list" ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground hover:bg-input"
          }`}
        >
          Requests
        </button>
        {canLodge && (
          <button
            onClick={() => { setCreated(false); setView("create"); }}
            className={`rounded px-2 py-1 text-xs font-medium ${
              view === "create" ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground hover:bg-input"
            }`}
          >
            + New
          </button>
        )}
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          aria-label="Refresh requests"
          className="ml-auto rounded px-2 py-1 text-xs font-medium text-foreground hover:bg-accent/10 disabled:opacity-50"
        >
          {loading ? <><BreathMark pending size="sm" />Refreshing...</> : "Refresh"}
        </button>
      </div>

      {!canLodge && <p className="text-xs text-muted-foreground">{MAMMOTH_NOT_ENABLED}</p>}
      {created && <p role="status" className="text-xs text-muted-foreground">Request submitted.</p>}
      {refreshError && <div role="alert" className="text-xs text-destructive"><p>Couldn’t refresh requests. Use Refresh to try again.</p><p>{refreshError}</p></div>}
      {error && <p className="text-xs text-destructive">{error}</p>}

      {canLodge && view === "create" ? (
        <CreateForm
          token={token}
          onCreated={() => {
            setCreated(true);
            setView("list");
            refresh();
          }}
        />
      ) : refreshError && requests.length === 0 ? null : (
        <RequestList requests={requests} loading={loading} onError={setError} />
      )}
    </div>
  );
}

function CreateForm({ token, onCreated }: { token: string; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [requestType, setRequestType] = useState<RequestType>("review");
  const [priority, setPriority] = useState<RequestPriority>("normal");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function attachSelection() {
    if (!isOfficeReady()) return;
    const text = await getSelectedText();
    if (text) {
      setDescription((prev) => (prev ? `${prev}\n\n---\n\n${text}` : text));
    }
  }

  async function handleSubmit() {
    if (!title.trim()) {
      setError("Title is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await createLegalRequest(
        { requestType: requestType, title, description: description || undefined, priority },
        token,
      );
      onCreated();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setError(MAMMOTH_NOT_ENABLED);
      } else {
        setError(`Couldn’t submit the request. Your form is still here. ${err instanceof Error ? err.message : "Please try again."}`);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-2">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Request title..."
        aria-label="Request title"
        className="w-full rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
      />

      <div className="flex gap-2">
        <select
          value={requestType}
          onChange={(e) => setRequestType(e.target.value as RequestType)}
          className="flex-1 rounded border border-input px-2 py-1.5 text-xs"
        >
          {REQUEST_TYPES.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>
        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value as RequestPriority)}
          className="flex-1 rounded border border-input px-2 py-1.5 text-xs"
        >
          {PRIORITIES.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>
      </div>

      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="Description / context..."
        aria-label="Description / context"
        rows={4}
        className="w-full resize-none rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
      />

      <button
        onClick={attachSelection}
        className="text-xs text-link hover:underline"
      >
        Attach selected text from document
      </button>

      {error && <p className="text-xs text-destructive">{error}</p>}

      <button
        onClick={handleSubmit}
        disabled={submitting}
        className="w-full rounded-md bg-primary dark:bg-primary-foreground px-3 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        {submitting ? <><BreathMark pending size="sm" />Creating...</> : "Create Request"}
      </button>
    </div>
  );
}

function RequestList({ requests, loading, onError }: {
  requests: LegalRequest[];
  loading: boolean;
  onError: (message: string | null) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);

  async function handleInsert(output: string) {
    if (!isOfficeReady()) return;
    onError(null);
    try {
      await insertText(output);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to insert text");
    }
  }

  if (loading) return <p className="text-xs text-muted-foreground"><BreathMark pending size="sm" />Loading requests...</p>;

  if (requests.length === 0) {
    return <p className="py-4 text-center text-xs text-muted-foreground">No legal requests yet.</p>;
  }

  return (
    <div className="space-y-2">
      {requests.map((req) => (
        <div key={req.id} className="rounded border border-border p-2">
          <div className="flex items-start justify-between">
            <span className="text-xs font-medium text-foreground">{req.title}</span>
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${STATUS_COLORS[req.status] ?? "bg-muted"}`}>
              {(req.status === "pending" || req.status === "in_progress") && <BreathMark pending size="sm" />}
              {req.status}
            </span>
          </div>
          <div className="mt-1 flex gap-2 text-[10px] text-muted-foreground">
            <span>{req.requestType}</span>
            <span>{req.priority}</span>
          </div>
          {req.description && (
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{req.description}</p>
          )}
          {req.status === "completed" && req.result?.output && (
            <div className="mt-2 space-y-2">
              <button
                type="button"
                onClick={() => setExpanded(expanded === req.id ? null : req.id)}
                aria-expanded={expanded === req.id}
                className="text-xs text-link hover:underline"
              >
                View result
              </button>
              {expanded === req.id && (
                <div className="space-y-2">
                  <p className="whitespace-pre-wrap text-xs text-foreground">{req.result.output}</p>
                  <button
                    type="button"
                    onClick={() => void handleInsert(req.result!.output!)}
                    className="rounded bg-accent/10 px-2 py-1 text-xs text-foreground hover:bg-accent/15"
                  >
                    Insert at cursor
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
