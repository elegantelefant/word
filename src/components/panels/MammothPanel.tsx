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
import { useSendNotice } from "@/components/SendNotice";
import { AiDisclaimer } from "@/components/AiDisclaimer";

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
  assigned: "bg-info/15 text-info",
  in_progress: "bg-info/15 text-info",
  awaiting_review: "bg-warning/15 text-foreground",
  completed: "bg-success/10 text-success",
  failed: "bg-destructive/15 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending: "Pending",
  assigned: "Assigned",
  in_progress: "In progress",
  awaiting_review: "Awaiting review",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function formatStatus(status: string): string {
  if (STATUS_LABELS[status]) return STATUS_LABELS[status];
  const words = status.replace(/_/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : status;
}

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
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  const begin = useLatestRequest();

  const refresh = useCallback(async ({ afterCreate = false } = {}) => {
    const isLatest = begin();
    setLoading(true);
    setRefreshError(null);
    if (!afterCreate) setJustSubmitted(false);

    try {
      const result = await listLegalRequests(token);
      if (isLatest()) {
        setRequests(result);
        setJustSubmitted(false);
      }
    } catch (err) {
      if (isLatest()) {
        setRefreshError(
          afterCreate
            ? "Your request was submitted, but the request list couldn't be refreshed. Click Refresh to check."
            : err instanceof Error
              ? err.message
              : "Failed to load requests",
        );
      }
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
          type="button"
          onClick={() => setView("list")}
          className={`rounded px-2 py-1 text-xs font-medium ${
            view === "list" ? "bg-accent/15 text-accent" : "bg-muted text-muted-foreground hover:bg-input"
          }`}
        >
          Requests
        </button>
        {canLodge && (
          <button
            type="button"
            onClick={() => {
              setJustSubmitted(false);
              setView("create");
            }}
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

      {canLodge && view === "create" ? (
        <CreateForm
          token={token}
          onCreated={() => {
            setJustSubmitted(true);
            setView("list");
            void refresh({ afterCreate: true });
          }}
        />
      ) : (
        <>
          {justSubmitted && !refreshError && (
            <p role="status" className="text-xs text-success">Request submitted.</p>
          )}
          {refreshError && <p role="alert" className="text-xs text-destructive">{refreshError}</p>}
          {actionError && <p role="alert" className="text-xs text-destructive">{actionError}</p>}
          <RequestList requests={requests} loading={loading} onError={setActionError} />
        </>
      )}
    </div>
  );
}

function CreateForm({ token, onCreated }: { token: string; onCreated: () => void }) {
  const announce = useSendNotice();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [requestType, setRequestType] = useState<RequestType>("review");
  const [priority, setPriority] = useState<RequestPriority>("normal");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  async function attachSelection() {
    setSubmitError(null);
    if (!isOfficeReady()) {
      setSubmitError("Attaching text needs Microsoft Word: open Elefant from the Word ribbon.");
      return;
    }
    try {
      const text = (await getSelectedText()).trim();
      if (!text) {
        setSubmitError("Select some text in your document to attach it.");
        return;
      }
      setDescription((prev) => (prev ? `${prev}\n\n---\n\n${text}` : text));
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Couldn't read the selected text from Word.");
    }
  }

  async function handleSubmit() {
    if (!title.trim()) {
      setSubmitError("Title is required.");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (!(await announce("elefant"))) return;
      await createLegalRequest(
        { requestType: requestType, title, description: description || undefined, priority },
        token,
      );
      onCreated();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setSubmitError(MAMMOTH_NOT_ENABLED);
      } else {
        const message = err instanceof Error ? err.message : "Failed to create request";
        setSubmitError(`Couldn't submit request: ${message}`);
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
        type="button"
        onClick={() => void attachSelection()}
        className="text-xs text-link hover:underline"
      >
        Attach selected text from document
      </button>

      {submitError && <p role="alert" className="text-xs text-destructive">{submitError}</p>}

      <button
        type="button"
        onClick={() => void handleSubmit()}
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
              {formatStatus(req.status)}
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
                  <AiDisclaimer subject="This result" />
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
