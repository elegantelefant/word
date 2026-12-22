// ABOUTME: Outlook pane — writing: check citations and draft a reply; reading: summarise, analyse attachments, save .eml, and draft replies.
// ABOUTME: Elefant mode when signed in, the user's own Gemini key otherwise; read-mode actions clear and abort on ItemChanged.

import { BreathMark } from "@/components/BreathMark";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/store/auth";
import { useSettings } from "@/store/settings";
import { PRICING_URL, useUpsell } from "@/store/upsell";
import { useHost } from "@/store/host";
import { useSendNotice } from "@/components/SendNotice";
import { useGoogleNotice } from "@/components/GoogleNotice";
import { CitationsPanel } from "./CitationsPanel";
import { DraftClause } from "@/components/DraftClause";
import { AiDisclaimer } from "@/components/AiDisclaimer";
import { UpgradePrompt } from "@/components/UpgradePrompt";
import { ApiError } from "@/api/client";
import { draftClause } from "@/api/clauses";
import { reviewFree, reviewPaid } from "@/api/review";
import {
  checkUploadedFileCitations,
  createOwnedBriefcase,
  listOwnedBriefcases,
  reviewUploadedFiles,
  saveEmailToBriefcase,
  uploadFileToBriefcase,
  type Briefcase,
  type SaveEmailAttachmentInput,
} from "@/api/briefcases";
import type { CitationFinding, CitationStatus } from "@/api/citations";
import type { ReviewResponse } from "@/types/api";
import {
  getSharedMailboxInfo,
  isComposing,
  isMailboxReady,
  listAttachments,
  onItemChanged,
  openReplyForm,
  readAttachmentContent,
  readCurrentEmailEml,
  supportsAttachmentContent,
  type MailAttachment,
} from "@/lib/mailbox";
import { isPlanLimit, planIncludes } from "@/lib/plan-features";
import { fallbackNote } from "@/lib/models";

// /draft takes one prompt; this frames it as a reply, with the thread as its context.
const REPLY_PROMPT = "Draft the body of a reply to this email thread. The reply should:";
// Summaries ride on /review (and the free review agent), whose result carries a summary.
const SUMMARY_INSTRUCTIONS =
  "Summarise this email thread for a lawyer in a few sentences: who wants what, by when, and what is still open. Use only what the emails say.";

const NOT_IN_MESSAGE = "Open Elefant from an email in Outlook.";

const CITATION_STATUS_LABELS: Record<CitationStatus, string> = {
  verified: "Found",
  mismatch: "Name differs",
  hallucinated: "Not found in the corpus",
  uncertain: "Not checked",
};

const CITATION_STATUS_STYLES: Record<CitationStatus, string> = {
  verified: "bg-success/10 text-success",
  mismatch: "bg-warning/10 text-foreground",
  hallucinated: "bg-destructive/10 text-destructive",
  uncertain: "bg-muted text-muted-foreground",
};

const isWebAddress = (url: string | null): url is string => !!url && /^https?:\/\//i.test(url);

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function summariseCitations(findings: CitationFinding[]): string {
  if (findings.length === 0) return "No citations found in the text.";
  const count = (status: CitationStatus) => findings.filter((f) => f.status === status).length;
  const counts = (Object.keys(CITATION_STATUS_LABELS) as CitationStatus[])
    .map((s) => `${CITATION_STATUS_LABELS[s]} ${count(s)}`)
    .join(", ");
  return `Checked ${findings.length} citation${findings.length === 1 ? "" : "s"}: ${counts}.`;
}

export function MailPanel() {
  const [itemRevision, setItemRevision] = useState(0);
  useEffect(() => onItemChanged(() => setItemRevision((revision) => revision + 1)), []);

  if (!isMailboxReady()) return <p className="py-6 text-center text-xs text-muted-foreground">{NOT_IN_MESSAGE}</p>;

  return (
    <div key={itemRevision} className="space-y-4">
      {isComposing() ? (
        <>
          <CitationsPanel />
          <Reply />
        </>
      ) : (
        <>
          <ThreadSummary />
          <ReadAttachments />
          <SaveToBriefcase />
          <ReadDraftReply />
        </>
      )}
    </div>
  );
}

function Reply() {
  const { tier, token, user } = useAuth();
  const { settings } = useSettings();
  const host = useHost();
  const { confirmGoogleSend, googleNotice } = useGoogleNotice();

  if (tier === "paid" && token) {
    if (!planIncludes(user, "draft")) return <UpgradePrompt feature="Drafting" />;
    return <DraftClause kind="reply" sendsTo="elefant" draft={async (prompt) => draftClause(`${REPLY_PROMPT} ${prompt}`, await host.body(), token)} />;
  }

  async function replyWithOwnKey(prompt: string) {
    const { runReply } = await import("@/lib/agent");
    return runReply(settings.apiKey, settings.model, prompt, await host.body());
  }

  return (
    <>
      {googleNotice}
      <DraftClause
        kind="reply"
        sendsTo="google"
        beforeSend={(scope) => confirmGoogleSend(settings.apiKey, scope)}
        draft={replyWithOwnKey}
        unavailable={settings.apiKey ? undefined : "Add your Gemini API key in Settings to draft."}
      />
    </>
  );
}

function ThreadSummary() {
  const { tier, token, user } = useAuth();
  const { settings } = useSettings();
  const host = useHost();
  const upsell = useUpsell();
  const announce = useSendNotice();
  const { confirmGoogleSend, googleNotice } = useGoogleNotice();
  const [summarising, setSummarising] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Set while a free summary runs: Cancel aborts it (#111).
  const cancel = useRef<AbortController | null>(null);
  const [cancellable, setCancellable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cancel.current?.abort();
    };
  }, []);

  const signedIn = tier === "paid" && !!token;
  const unavailable = !signedIn && !settings.apiKey;

  async function handleSummarise() {
    setSummarising(true);
    setSummary(null);
    setNote(null);
    setError(null);
    setPlanLimit(false);
    try {
      if (!signedIn && !(await confirmGoogleSend(settings.apiKey, "email thread for summary"))) return;
      const thread = await host.body();
      if (!active.current) return;
      if (!thread.trim()) {
        setError("This message doesn't have any text to summarise.");
        return;
      }
      if (!(await announce(signedIn ? "elefant" : "google"))) return;
      if (!active.current) return;
      if (!signedIn) {
        cancel.current = new AbortController();
        setCancellable(true);
      }
      const result = signedIn
        ? await reviewPaid(thread, token, SUMMARY_INSTRUCTIONS)
        : await reviewFree(thread, settings.apiKey, settings.model, SUMMARY_INSTRUCTIONS, cancel.current?.signal);
      if (!active.current) return;
      const text = result.summary?.trim();
      if (!text) throw new Error("The summary came back empty.");
      setSummary(text);
      if ("answeredBy" in result) setNote(fallbackNote(settings.model, result.answeredBy));
    } catch (err) {
      if (cancel.current?.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Summary failed");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      cancel.current = null;
      setCancellable(false);
      setSummarising(false);
    }
  }

  const limits = user?.entitlements as Record<string, unknown> | undefined;
  if (signedIn && (limits?.reviewRequestsMonthly === 0 || limits?.reviewRequestsDaily === 0)) {
    return <UpgradePrompt feature="Summarising" />;
  }

  return (
    <div className="space-y-1.5">
      {googleNotice}
      <button
        type="button"
        onClick={() => void handleSummarise()}
        disabled={unavailable || summarising}
        className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        {summarising ? <><BreathMark pending size="sm" />Summarising...</> : "Summarise this thread"}
      </button>
      {cancellable && (
        <button
          type="button"
          onClick={() => cancel.current?.abort()}
          className="ml-1.5 rounded border border-input px-2 py-1 text-xs text-foreground hover:bg-muted"
        >
          Cancel
        </button>
      )}
      {unavailable && <p className="text-xs text-muted-foreground">Add your Gemini API key in Settings to summarise.</p>}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {summary !== null && (
        <>
          <p role="status" className="whitespace-pre-wrap text-xs text-foreground">{summary}</p>
          <AiDisclaimer subject="This summary" />
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
          {upsell && planLimit && (
            <>
              {" "}
              <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
                See plans
              </a>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function ReadAttachments() {
  const { tier, token, user } = useAuth();
  const announce = useSendNotice();
  const upsell = useUpsell();

  const attachments = listAttachments();
  const supported = supportsAttachmentContent();
  const signedIn = tier === "paid" && !!token;

  const [busy, setBusy] = useState<{ id: string; mode: "review" | "citations" } | null>(null);
  const [reviewResult, setReviewResult] = useState<{ name: string; review: ReviewResponse } | null>(null);
  const [citationResult, setCitationResult] = useState<{ name: string; findings: CitationFinding[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);

  const inFlight = useRef<AbortController | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      inFlight.current?.abort();
    };
  }, []);

  if (attachments.length === 0) return null;

  const limits = user?.entitlements as Record<string, unknown> | undefined;
  const reviewAllowed = !(limits?.reviewRequestsMonthly === 0 || limits?.reviewRequestsDaily === 0);
  const citationsAllowed = planIncludes(user, "citationCheck");

  async function runAttachmentAction(attachment: MailAttachment, mode: "review" | "citations") {
    if (!token) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setBusy({ id: attachment.id, mode });
    setError(null);
    setPlanLimit(false);
    setReviewResult(null);
    setCitationResult(null);

    try {
      if (!(await announce("elefant"))) return;
      if (!active.current || controller.signal.aborted) return;

      const content = await readAttachmentContent(attachment);
      if (!active.current || controller.signal.aborted) return;

      if (content.kind === "url") {
        setError("Cloud link attachments cannot be analysed directly from Outlook. Download the file first.");
        return;
      }

      const { fileId } = await uploadFileToBriefcase(
        {
          filename: content.name,
          bytes: content.bytes,
          contentType: content.contentType,
        },
        token,
        controller.signal,
      );
      if (!active.current || controller.signal.aborted) return;

      if (mode === "review") {
        const review = await reviewUploadedFiles([fileId], token, { signal: controller.signal });
        if (!active.current || controller.signal.aborted) return;
        setReviewResult({ name: content.name, review });
      } else {
        const findings = await checkUploadedFileCitations(fileId, token, controller.signal);
        if (!active.current || controller.signal.aborted) return;
        setCitationResult({ name: content.name, findings });
      }
    } catch (err) {
      if (!active.current || controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Attachment analysis failed.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        if (active.current) setBusy(null);
      }
    }
  }

  return (
    <section className="space-y-2 border-t border-border pt-3">
      <h3 className="text-xs font-medium text-foreground">Attachments ({attachments.length})</h3>
      {!signedIn ? (
        <p className="text-xs text-muted-foreground">Sign in to Elefant in Settings to review attachments or check their citations.</p>
      ) : (
        <>
          {!supported && (
            <p className="text-xs text-muted-foreground">Attachment analysis requires Outlook Mailbox 1.8 or newer.</p>
          )}
          <ul className="space-y-1.5">
            {attachments.map((att) => {
              const isReviewing = busy?.id === att.id && busy.mode === "review";
              const isChecking = busy?.id === att.id && busy.mode === "citations";
              const disabled = !supported || att.tooLarge || busy !== null;
              return (
                <li key={att.id} className="space-y-1.5 rounded border border-border p-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">{att.name}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{formatBytes(att.size)}</span>
                  </div>
                  {att.tooLarge && (
                    <p className="text-[11px] text-destructive">Over 25 MB limit. Cannot analyse in Outlook.</p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {reviewAllowed && (
                      <button
                        type="button"
                        onClick={() => void runAttachmentAction(att, "review")}
                        disabled={disabled}
                        className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
                      >
                        {isReviewing ? <><BreathMark pending size="sm" />Reviewing...</> : "Review"}
                      </button>
                    )}
                    {citationsAllowed && (
                      <button
                        type="button"
                        onClick={() => void runAttachmentAction(att, "citations")}
                        disabled={disabled}
                        className="rounded border border-input px-2 py-1 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        {isChecking ? <><BreathMark pending size="sm" />Checking...</> : "Check citations"}
                      </button>
                    )}
                    {(isReviewing || isChecking) && (
                      <button
                        type="button"
                        onClick={() => inFlight.current?.abort()}
                        className="rounded border border-input px-2 py-1 text-xs text-foreground hover:bg-muted"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
              {upsell && planLimit && (
                <>
                  {" "}
                  <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
                    See plans
                  </a>
                </>
              )}
            </p>
          )}
          {reviewResult && (
            <div className="space-y-1.5 rounded border border-border p-2 text-xs">
              <p className="font-medium text-foreground">Review: {reviewResult.name}</p>
              <p role="status" className="whitespace-pre-wrap text-foreground">{reviewResult.review.summary}</p>
              {reviewResult.review.issues && reviewResult.review.issues.length > 0 && (
                <ul className="space-y-1">
                  {reviewResult.review.issues.map((issue, idx) => (
                    <li key={idx} className="rounded bg-muted/50 p-1.5">
                      <p className="font-medium text-foreground">{issue.description}</p>
                      {issue.recommendation && (
                        <p className="mt-0.5 text-muted-foreground">{issue.recommendation}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <AiDisclaimer subject="This review" />
            </div>
          )}
          {citationResult && (
            <div className="space-y-1.5 rounded border border-border p-2 text-xs">
              <p className="font-medium text-foreground">Citations: {citationResult.name}</p>
              <p role="status" className="text-muted-foreground">{summariseCitations(citationResult.findings)}</p>
              <ul className="space-y-1">
                {citationResult.findings.map((finding, idx) => (
                  <li key={`${finding.citation}-${idx}`} className="rounded border border-border px-2 py-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-foreground">{finding.citation}</span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${CITATION_STATUS_STYLES[finding.status]}`}>
                        {CITATION_STATUS_LABELS[finding.status]}
                      </span>
                    </div>
                    {isWebAddress(finding.sourceUrl) && (
                      <a
                        href={finding.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Source for ${finding.citation}`}
                        className="mt-1 inline-block text-link hover:underline"
                      >
                        Source
                      </a>
                    )}
                  </li>
                ))}
              </ul>
              <AiDisclaimer subject="This citation check" />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function SaveToBriefcase() {
  const { tier, token } = useAuth();
  const announce = useSendNotice();
  const upsell = useUpsell();

  const [open, setOpen] = useState(false);
  const [loadingBriefcases, setLoadingBriefcases] = useState(false);
  const [briefcases, setBriefcases] = useState<Briefcase[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [sharedMailbox, setSharedMailbox] = useState<{ isShared: boolean; owner?: string }>({ isShared: false });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);

  const inFlight = useRef<AbortController | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      inFlight.current?.abort();
    };
  }, []);

  if (tier !== "paid" || !token) return null;

  const attachments = listAttachments();
  const eligibleAttachments = attachments.filter((att) => !att.tooLarge);
  const oversizedAttachments = attachments.filter((att) => att.tooLarge);
  const supportsAttachments = supportsAttachmentContent();

  async function handleToggleOpen() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setError(null);
    setPlanLimit(false);
    setStatus(null);
    setLoadingBriefcases(true);

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    try {
      const [owned, shared] = await Promise.all([
        listOwnedBriefcases(token!, controller.signal),
        getSharedMailboxInfo(),
      ]);
      if (!active.current || controller.signal.aborted) return;
      setBriefcases(owned);
      setSharedMailbox(shared);
      if (owned.length > 0) {
        setSelectedId((prev) => (prev && owned.some((b) => b.id === prev) ? prev : owned[0]!.id));
      }
    } catch (err) {
      if (!active.current || controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to load briefcases.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (active.current) setLoadingBriefcases(false);
    }
  }

  async function handleCreateBriefcase() {
    const trimmed = newName.trim();
    if (!trimmed || !token) return;
    setCreating(true);
    setError(null);
    setPlanLimit(false);
    try {
      const created = await createOwnedBriefcase(trimmed, token);
      if (!active.current) return;
      setBriefcases((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setNewName("");
    } catch (err) {
      if (!active.current) return;
      setError(err instanceof Error ? err.message : "Failed to create briefcase.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (active.current) setCreating(false);
    }
  }

  async function handleSave() {
    if (!token || !selectedId) return;
    setError(null);
    setPlanLimit(false);
    setStatus(null);

    if (!(await announce("elefant"))) return;
    if (!active.current) return;

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(true);

    try {
      const eml = await readCurrentEmailEml();
      if (!active.current || controller.signal.aborted) return;

      const attachmentInputs: SaveEmailAttachmentInput[] = [];
      const skippedNames: string[] = [];

      if (includeAttachments && supportsAttachments && eligibleAttachments.length > 0) {
        for (const att of eligibleAttachments) {
          if (!active.current || controller.signal.aborted) return;
          const content = await readAttachmentContent(att);
          if (content.kind === "url") {
            skippedNames.push(att.name);
          } else {
            attachmentInputs.push({
              filename: content.name,
              bytes: content.bytes,
              contentType: content.contentType,
            });
          }
        }
      }

      const result = await saveEmailToBriefcase(
        {
          emlFilename: eml.filename,
          emlBytes: eml.bytes,
          attachments: attachmentInputs,
          briefcaseId: selectedId,
        },
        token,
        controller.signal,
      );
      if (!active.current || controller.signal.aborted) return;

      const targetName = briefcases.find((b) => b.id === selectedId)?.name ?? "Briefcase";
      const savedCount = result.attachmentFileIds.length;
      const baseNotice = savedCount > 0
        ? `Saved ${eml.filename} and ${savedCount} attachment${savedCount === 1 ? "" : "s"} to ${targetName}.`
        : `Saved ${eml.filename} to ${targetName}.`;
      const extraNotes: string[] = [];
      if (skippedNames.length > 0) {
        extraNotes.push(`Skipped cloud link attachment${skippedNames.length === 1 ? "" : "s"}: ${skippedNames.join(", ")}.`);
      }
      if (result.failedAttachments.length > 0) {
        extraNotes.push(`Couldn't save: ${result.failedAttachments.map((f) => f.filename).join(", ")}.`);
      }
      setStatus(extraNotes.length > 0 ? `${baseNotice} ${extraNotes.join(" ")}` : baseNotice);
    } catch (err) {
      if (!active.current || controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to save email to briefcase.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
      }
      if (active.current) setSaving(false);
    }
  }

  return (
    <section className="space-y-2 border-t border-border pt-3">
      <button
        type="button"
        onClick={() => void handleToggleOpen()}
        aria-expanded={open}
        className="rounded border border-input px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
      >
        Save to Briefcase
      </button>

      {open && (
        <div className="space-y-2 rounded border border-border p-2 text-xs">
          {sharedMailbox.isShared && (
            <p role="note" className="rounded bg-warning/10 p-2 text-xs text-foreground">
              Shared mailbox ({sharedMailbox.owner}): saving copies this email into your own Elefant briefcase. Check firm policy before saving shared-mailbox correspondence.
            </p>
          )}

          {loadingBriefcases ? (
            <p className="text-muted-foreground"><BreathMark pending size="sm" />Loading briefcases...</p>
          ) : (
            <>
              <div className="space-y-1">
                <label htmlFor="outlook-briefcase-select" className="block font-medium text-foreground">
                  Owned briefcase
                </label>
                {briefcases.length > 0 ? (
                  <select
                    id="outlook-briefcase-select"
                    aria-label="Briefcase"
                    value={selectedId}
                    onChange={(e) => setSelectedId(e.target.value)}
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
                  >
                    {briefcases.map((bc) => (
                      <option key={bc.id} value={bc.id}>{bc.name}</option>
                    ))}
                  </select>
                ) : (
                  <p className="text-muted-foreground">No owned briefcases yet. Create one below.</p>
                )}
              </div>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="New briefcase name"
                  aria-label="New briefcase name"
                  className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateBriefcase()}
                  disabled={creating || !newName.trim()}
                  className="rounded border border-input px-2 py-1 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                >
                  {creating ? <><BreathMark pending size="sm" />Creating...</> : "Create"}
                </button>
              </div>

              {eligibleAttachments.length > 0 && supportsAttachments && (
                <label className="flex items-center gap-1.5 text-foreground">
                  <input
                    type="checkbox"
                    checked={includeAttachments}
                    onChange={(e) => setIncludeAttachments(e.target.checked)}
                  />
                  Include attachments ({eligibleAttachments.length})
                </label>
              )}

              {oversizedAttachments.length > 0 && (
                <p className="text-[11px] text-muted-foreground">
                  Skipped over 25 MB: {oversizedAttachments.map((a) => a.name).join(", ")}.
                </p>
              )}

              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || !selectedId}
                className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
              >
                {saving ? <><BreathMark pending size="sm" />Saving...</> : "Save email"}
              </button>
            </>
          )}

          {status && <p role="status" className="text-xs text-success">{status}</p>}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
              {upsell && planLimit && (
                <>
                  {" "}
                  <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
                    See plans
                  </a>
                </>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function ReadDraftReply() {
  const { tier, token, user } = useAuth();
  const host = useHost();
  const announce = useSendNotice();
  const upsell = useUpsell();

  const [prompt, setPrompt] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [drafted, setDrafted] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);

  const inFlight = useRef<AbortController | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      inFlight.current?.abort();
    };
  }, []);

  if (tier !== "paid" || !token) return null;
  if (!planIncludes(user, "draft")) return <UpgradePrompt feature="Drafting" />;

  async function handleDraftReply() {
    const description = prompt.trim();
    if (!description || !token) return;

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setDrafting(true);
    setDrafted(null);
    setNotice(null);
    setError(null);
    setPlanLimit(false);

    try {
      const thread = await host.body();
      if (!active.current || controller.signal.aborted) return;
      if (!thread.trim()) {
        setError("This message doesn't have any text to reply to.");
        return;
      }
      if (!(await announce("elefant"))) return;
      if (!active.current || controller.signal.aborted) return;

      const text = await draftClause(
        `${REPLY_PROMPT} ${description}`,
        thread,
        token,
        { ephemeral: true, signal: controller.signal },
      );
      if (!active.current || controller.signal.aborted) return;

      setDrafted(text);

      const opened = await openReplyForm(text);
      if (!active.current || controller.signal.aborted) return;

      if (opened.ok) {
        setNotice("Opened in an Outlook reply window.");
      } else {
        try {
          await navigator.clipboard.writeText(text);
          setNotice(`${opened.message} Copied the reply. Paste it into your message.`);
        } catch {
          setError(`${opened.message} Select the draft and copy it yourself.`);
        }
      }
    } catch (err) {
      if (!active.current || controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to draft reply");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
      }
      if (active.current) setDrafting(false);
    }
  }

  async function handleCopy() {
    if (!drafted) return;
    setError(null);
    setNotice(null);
    try {
      await navigator.clipboard.writeText(drafted);
      setNotice("Copied.");
    } catch {
      setError("Couldn't copy. Select the draft and copy it yourself.");
    }
  }

  return (
    <section className="space-y-1.5 border-t border-border pt-3">
      <textarea
        value={prompt}
        onChange={(e) => {
          setPrompt(e.target.value);
          setDrafted(null);
          setNotice(null);
          setError(null);
        }}
        placeholder="What should the reply say?"
        aria-label="Draft a reply"
        rows={3}
        className="w-full rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
      />
      <button
        type="button"
        onClick={() => void handleDraftReply()}
        disabled={drafting || !prompt.trim()}
        className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
      >
        {drafting ? <><BreathMark pending size="sm" />Drafting...</> : "Draft reply"}
      </button>
      {drafted && (
        <div className="space-y-1.5 rounded border border-border p-2">
          <p className="whitespace-pre-wrap text-xs text-foreground">{drafted}</p>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="rounded bg-accent/10 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/15"
          >
            Copy
          </button>
        </div>
      )}
      {notice && <p role="status" className="text-xs text-success">{notice}</p>}
      {drafted && <AiDisclaimer subject="This reply" />}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
          {upsell && planLimit && (
            <>
              {" "}
              <a href={PRICING_URL} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-4 hover:text-link/80">
                See plans
              </a>
            </>
          )}
        </p>
      )}
    </section>
  );
}
