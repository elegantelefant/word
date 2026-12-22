// ABOUTME: Outlook pane — compose: citations & ephemeral reply; read: summary, attachment review/citations, save .eml, & ephemeral reply.
// ABOUTME: Elefant mode when signed in, the user's own Gemini key otherwise; ItemChanged resets all panel state and aborts pending work.

import { BreathMark } from "@/components/BreathMark";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { PopOutLink } from "@/components/PopOutLink";
import { ApiError } from "@/api/client";
import { checkCitations, type CitationFinding, type CitationStatus } from "@/api/citations";
import { draftClause } from "@/api/clauses";
import {
  EML_MIME_TYPE,
  getFilePreview,
  inferAttachmentContentType,
  isNoTextLayerError,
  listBriefcases,
  reviewUploadedFile,
  uploadFileBytes,
  type Briefcase,
} from "@/api/files";
import { reviewFree, reviewPaid } from "@/api/review";
import {
  buildCurrentMessageEml,
  canReadAttachments,
  getSharedMailboxInfo,
  isComposing,
  isMailboxReady,
  listAttachments,
  onItemChanged,
  openReplyForm,
  readAttachmentContent,
  type MailboxAttachment,
  type SharedMailboxInfo,
} from "@/lib/mailbox";
import { isPlanLimit, planIncludes } from "@/lib/plan-features";
import { fallbackNote } from "@/lib/models";
import type { ReviewResponse } from "@/types/api";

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

function summariseCitations(findings: CitationFinding[]): string {
  if (findings.length === 0) return "No citations found in this attachment.";
  const count = (status: CitationStatus) => findings.filter((f) => f.status === status).length;
  const counts = (Object.keys(CITATION_STATUS_LABELS) as CitationStatus[])
    .map((s) => `${CITATION_STATUS_LABELS[s]} ${count(s)}`)
    .join(", ");
  return `Checked ${findings.length} citation${findings.length === 1 ? "" : "s"}: ${counts}.`;
}

function formatFileSize(bytes: number): string {
  if (bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isReviewAllowed(entitlements: unknown): boolean {
  const limits = entitlements as Record<string, unknown> | undefined;
  return limits?.reviewRequestsMonthly !== 0 && limits?.reviewRequestsDaily !== 0;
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
        <ReadModePane />
      )}
    </div>
  );
}

function ReadModePane() {
  const { tier, token } = useAuth();
  const signedIn = tier === "paid" && !!token;
  const attachments = listAttachments();

  return (
    <div className="space-y-4">
      <ThreadSummary />
      {attachments.length > 0 && <AttachmentsSection attachments={attachments} />}
      {signedIn && token && <ReadModeReplySection token={token} />}
      {signedIn && token && <SaveToBriefcaseSection token={token} attachments={attachments} />}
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
    return (
      <DraftClause
        kind="reply"
        sendsTo="elefant"
        draft={async (prompt) =>
          draftClause(`${REPLY_PROMPT} ${prompt}`, await host.body(), token, { ephemeral: true })
        }
      />
    );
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

  if (signedIn && !isReviewAllowed(user?.entitlements)) {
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

type AttachmentJobKind = "review" | "citations";

interface AttachmentAnalysis {
  attachmentId: string;
  attachmentName: string;
  kind: AttachmentJobKind;
  review?: ReviewResponse;
  citations?: CitationFinding[];
}

function AttachmentsSection({ attachments }: { attachments: MailboxAttachment[] }) {
  const { tier, token, user } = useAuth();
  const announce = useSendNotice();
  const upsell = useUpsell();
  const signedIn = tier === "paid" && !!token;
  const canRead = canReadAttachments();
  const canReview = isReviewAllowed(user?.entitlements);
  const canCite = planIncludes(user, "citationCheck");

  const [busy, setBusy] = useState<{ id: string; kind: AttachmentJobKind } | null>(null);
  const [analysis, setAnalysis] = useState<AttachmentAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => {
    inFlight.current?.abort();
  }, []);

  function handleCancel() {
    inFlight.current?.abort();
    inFlight.current = null;
    setBusy(null);
  }

  async function runAttachmentAction(attachment: MailboxAttachment, kind: AttachmentJobKind) {
    if (!signedIn || !token) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setBusy({ id: attachment.id, kind });
    setAnalysis(null);
    setError(null);
    setPlanLimit(false);

    try {
      if (!(await announce("elefant"))) return;
      if (controller.signal.aborted) return;

      const content = await readAttachmentContent(attachment.id, attachment.size);
      if (controller.signal.aborted) return;

      if (content.kind === "too-large") {
        setError(`${attachment.name} exceeds the 25 MB attachment limit.`);
        return;
      }
      if (content.kind === "cloud-url") {
        setError(
          `${attachment.name} is a OneDrive/SharePoint link and cannot be downloaded automatically. Download it in Outlook to analyse it.`,
        );
        return;
      }
      if (content.kind === "unsupported-host") {
        setError(content.message);
        return;
      }
      if (content.kind === "unsupported-format") {
        setError(`${attachment.name} cannot be read directly from Outlook.`);
        return;
      }

      const contentType = inferAttachmentContentType(attachment.name, attachment.contentType);
      const { fileId } = await uploadFileBytes(
        { filename: attachment.name, bytes: content.bytes, contentType },
        token,
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (kind === "review") {
        const review = await reviewUploadedFile(fileId, token, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setAnalysis({ attachmentId: attachment.id, attachmentName: attachment.name, kind: "review", review });
      } else {
        let previewText: string;
        try {
          const preview = await getFilePreview(fileId, token, controller.signal);
          previewText = preview.text ?? "";
        } catch (err) {
          if (isNoTextLayerError(err)) {
            setError(
              `${attachment.name} appears to be a scanned PDF with no selectable text layer, so citations cannot be checked automatically.`,
            );
            return;
          }
          throw err;
        }
        if (controller.signal.aborted) return;
        if (!previewText.trim()) {
          setError(`No readable text was found in ${attachment.name}.`);
          return;
        }
        const citations = await checkCitations(previewText, token, controller.signal);
        if (controller.signal.aborted) return;
        setAnalysis({ attachmentId: attachment.id, attachmentName: attachment.name, kind: "citations", citations });
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : `Couldn't analyse ${attachment.name}.`);
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <section aria-label="Attachments" className="space-y-2 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-foreground">
          Attachments ({attachments.length})
        </h3>
        {busy && (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded border border-input px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
          >
            Cancel
          </button>
        )}
      </div>

      {!signedIn && (
        <p className="text-xs text-muted-foreground">
          Sign in from Settings to review attachments or check their citations.
        </p>
      )}

      <ul className="space-y-2">
        {attachments.map((att) => {
          const isThisReview = busy?.id === att.id && busy.kind === "review";
          const isThisCitations = busy?.id === att.id && busy.kind === "citations";
          const sizeLabel = formatFileSize(att.size);
          return (
            <li key={att.id} className="space-y-1.5 rounded border border-border bg-card p-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words font-medium text-foreground">{att.name}</span>
                {sizeLabel && <span className="shrink-0 text-[10px] text-muted-foreground">{sizeLabel}</span>}
              </div>

              {att.tooLarge ? (
                <p className="text-[11px] text-muted-foreground">Over 25 MB limit.</p>
              ) : att.attachmentType === "cloud" ? (
                <p className="text-[11px] text-muted-foreground">
                  OneDrive/SharePoint link — download in Outlook to analyse.
                </p>
              ) : !att.analysable ? (
                <p className="text-[11px] text-muted-foreground">
                  Only .docx and .pdf attachments can be analysed.
                </p>
              ) : signedIn ? (
                !canRead ? (
                  <p className="text-[11px] text-muted-foreground">
                    Reading attachments requires a newer version of Outlook (Mailbox 1.8).
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {canReview && (
                      <button
                        type="button"
                        onClick={() => void runAttachmentAction(att, "review")}
                        disabled={!!busy}
                        aria-label={`Review ${att.name}`}
                        className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-[11px] font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
                      >
                        {isThisReview ? <><BreathMark pending size="sm" />Reviewing...</> : "Review"}
                      </button>
                    )}
                    {canCite && (
                      <button
                        type="button"
                        onClick={() => void runAttachmentAction(att, "citations")}
                        disabled={!!busy}
                        aria-label={`Check citations in ${att.name}`}
                        className="rounded border border-input px-2 py-1 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        {isThisCitations ? <><BreathMark pending size="sm" />Checking...</> : "Check citations"}
                      </button>
                    )}
                  </div>
                )
              ) : null}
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
              <PopOutLink href={PRICING_URL}>See plans</PopOutLink>
            </>
          )}
        </p>
      )}

      {analysis?.kind === "review" && analysis.review && (
        <div className="space-y-2 rounded border border-border bg-card p-2.5">
          <h4 className="text-[11px] font-semibold text-foreground">
            Review: {analysis.attachmentName}
          </h4>
          {analysis.review.summary && (
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
              {analysis.review.summary}
            </p>
          )}
          {analysis.review.issues && analysis.review.issues.length > 0 && (
            <ul className="space-y-1.5">
              {analysis.review.issues.map((issue, idx) => (
                <li key={idx} className="rounded border border-border p-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {issue.category && (
                      <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                        {issue.category}
                      </span>
                    )}
                    {issue.severity && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {issue.severity}
                      </span>
                    )}
                  </div>
                  {issue.description && <p className="mt-1 text-foreground">{issue.description}</p>}
                  {issue.explanation && <p className="mt-0.5 text-muted-foreground">{issue.explanation}</p>}
                  {issue.recommendation && (
                    <span className="mt-1 inline-block rounded bg-success/10 px-1.5 py-0.5 text-[10px] font-medium uppercase text-success">
                      {issue.recommendation}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <AiDisclaimer subject="This review" />
        </div>
      )}

      {analysis?.kind === "citations" && analysis.citations && (
        <div className="space-y-2 rounded border border-border bg-card p-2.5">
          <h4 className="text-[11px] font-semibold text-foreground">
            Citations: {analysis.attachmentName}
          </h4>
          <p role="status" className="text-xs text-muted-foreground">
            {summariseCitations(analysis.citations)}
          </p>
          {analysis.citations.length > 0 && (
            <ul className="space-y-1.5">
              {analysis.citations.map((finding, idx) => (
                <li key={`${finding.citation}-${idx}`} className="rounded border border-border px-2 py-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words font-medium text-foreground">{finding.citation}</span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${CITATION_STATUS_STYLES[finding.status]}`}
                    >
                      {CITATION_STATUS_LABELS[finding.status]}
                    </span>
                  </div>
                  {isWebAddress(finding.sourceUrl) && (
                    <div className="mt-1">
                      <a
                        href={finding.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Source for ${finding.citation}`}
                        className="text-link hover:underline"
                      >
                        Source
                      </a>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <AiDisclaimer subject="This citation check" />
        </div>
      )}
    </section>
  );
}

function ReadModeReplySection({ token }: { token: string }) {
  const { user } = useAuth();
  const host = useHost();
  const announce = useSendNotice();
  const upsell = useUpsell();

  const [prompt, setPrompt] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [drafted, setDrafted] = useState<string | null>(null);
  const [showDraftBox, setShowDraftBox] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => {
    inFlight.current?.abort();
  }, []);

  if (!planIncludes(user, "draft")) {
    return (
      <section aria-label="Draft reply" className="border-t border-border pt-3">
        <UpgradePrompt feature="Drafting" />
      </section>
    );
  }

  function handleCancel() {
    inFlight.current?.abort();
    inFlight.current = null;
    setDrafting(false);
  }

  async function handleCopyReply(text: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copied.");
    } catch {
      setError("Couldn't copy. Select the draft and copy it yourself.");
    }
  }

  async function handleDraftReply() {
    const description = prompt.trim();
    if (!description) return;

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setDrafting(true);
    setDrafted(null);
    setShowDraftBox(false);
    setNotice(null);
    setError(null);
    setPlanLimit(false);

    try {
      const thread = await host.body();
      if (controller.signal.aborted) return;
      if (!thread.trim()) {
        setError("This message doesn't have any text to reply to.");
        return;
      }
      if (!(await announce("elefant"))) return;
      if (controller.signal.aborted) return;

      const text = await draftClause(`${REPLY_PROMPT} ${description}`, thread, token, {
        ephemeral: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      setDrafted(text);
      const outcome = openReplyForm(text);
      if (outcome.status === "opened") {
        setShowDraftBox(false);
        setNotice("Opened reply draft in Outlook.");
        return;
      }

      setShowDraftBox(true);
      const prefix =
        outcome.status === "too-large"
          ? "This reply is over Outlook's size limit for a reply window."
          : "Couldn't open an Outlook reply window.";
      try {
        await navigator.clipboard.writeText(text);
        setNotice(`${prefix} Copied the reply. Paste it into your message.`);
      } catch {
        setError(`${prefix} Use Copy reply or select the draft and copy it yourself.`);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to draft reply");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setDrafting(false);
      }
    }
  }

  return (
    <section aria-label="Draft reply" className="space-y-1.5 border-t border-border pt-3">
      <h3 className="text-xs font-semibold text-foreground">Draft reply</h3>
      <textarea
        value={prompt}
        onChange={(e) => {
          setPrompt(e.target.value);
          setNotice(null);
        }}
        placeholder="What should the reply say?"
        aria-label="Draft a reply"
        rows={3}
        className="w-full rounded border border-input px-2 py-1.5 text-xs focus:border-ring focus:outline-none"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => void handleDraftReply()}
          disabled={drafting || !prompt.trim()}
          className="rounded bg-primary dark:bg-primary-foreground px-2 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
        >
          {drafting ? <><BreathMark pending size="sm" />Drafting...</> : "Draft reply"}
        </button>
        {drafting && (
          <button
            type="button"
            onClick={handleCancel}
            className="rounded border border-input px-2 py-1 text-xs text-foreground hover:bg-muted"
          >
            Cancel
          </button>
        )}
        {drafted && !showDraftBox && (
          <button
            type="button"
            onClick={() => void handleCopyReply(drafted)}
            className="rounded bg-accent/10 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/15"
          >
            Copy reply
          </button>
        )}
      </div>

      {drafted && showDraftBox && (
        <div className="space-y-1.5 rounded border border-border p-2">
          <p className="whitespace-pre-wrap break-words text-xs text-foreground">{drafted}</p>
          <button
            type="button"
            onClick={() => void handleCopyReply(drafted)}
            className="rounded bg-accent/10 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/15"
          >
            Copy reply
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
              <PopOutLink href={PRICING_URL}>See plans</PopOutLink>
            </>
          )}
        </p>
      )}
    </section>
  );
}

function SaveToBriefcaseSection({ token, attachments }: { token: string; attachments: MailboxAttachment[] }) {
  const announce = useSendNotice();
  const upsell = useUpsell();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [briefcases, setBriefcases] = useState<Briefcase[]>([]);
  const [briefcaseId, setBriefcaseId] = useState("");
  const [sharedMailbox, setSharedMailbox] = useState<SharedMailboxInfo>({ isShared: false });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(attachments.filter((a) => a.attachmentType === "file" && !a.tooLarge).map((a) => a.id)),
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planLimit, setPlanLimit] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const loadedOnce = useRef(false);

  useEffect(() => () => {
    inFlight.current?.abort();
  }, []);

  const loadBriefcasesAndMailbox = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setLoading(true);
    setError(null);
    setPlanLimit(false);
    try {
      const [list, shared] = await Promise.all([
        listBriefcases(token, controller.signal),
        getSharedMailboxInfo(),
      ]);
      if (controller.signal.aborted) return;
      loadedOnce.current = true;
      setBriefcases(list);
      setSharedMailbox(shared);
      setBriefcaseId((current) => (current && list.some((b) => b.id === current) ? current : list[0]?.id ?? ""));
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Couldn't load your briefcases.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  }, [token]);

  function handleToggle() {
    const next = !open;
    setOpen(next);
    if (next && !loadedOnce.current) {
      void loadBriefcasesAndMailbox();
    }
  }

  function toggleAttachment(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSave() {
    if (!briefcaseId) {
      setError("Select a briefcase before saving.");
      return;
    }

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    setSaving(true);
    setStatus(null);
    setError(null);
    setPlanLimit(false);

    try {
      if (!(await announce("elefant"))) return;
      if (controller.signal.aborted) return;

      const eml = await buildCurrentMessageEml();
      if (controller.signal.aborted) return;

      await uploadFileBytes(
        {
          filename: eml.filename,
          bytes: eml.bytes,
          contentType: EML_MIME_TYPE,
          briefcaseId,
        },
        token,
        controller.signal,
      );
      if (controller.signal.aborted) return;

      let uploadedAttachments = 0;
      const skipped: string[] = [];

      for (const att of attachments) {
        if (!selectedIds.has(att.id)) continue;
        const content = await readAttachmentContent(att.id, att.size);
        if (controller.signal.aborted) return;
        if (content.kind !== "bytes") {
          skipped.push(att.name);
          continue;
        }
        await uploadFileBytes(
          {
            filename: att.name,
            bytes: content.bytes,
            contentType: inferAttachmentContentType(att.name, att.contentType),
            briefcaseId,
          },
          token,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        uploadedAttachments += 1;
      }

      const targetName = briefcases.find((b) => b.id === briefcaseId)?.name ?? "briefcase";
      const attachmentPart =
        uploadedAttachments > 0
          ? ` and ${uploadedAttachments} attachment${uploadedAttachments === 1 ? "" : "s"}`
          : "";
      const skippedPart =
        skipped.length > 0 ? ` Skipped: ${skipped.join(", ")}.` : "";
      setStatus(`Saved ${eml.filename}${attachmentPart} to ${targetName}.${skippedPart}`);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to save email to briefcase.");
      setPlanLimit(err instanceof ApiError && isPlanLimit(err.reason));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <section aria-label="Save email to briefcase" className="space-y-2 border-t border-border pt-3">
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        className="w-full rounded border border-input px-2 py-1.5 text-left text-xs font-medium text-foreground hover:bg-muted"
      >
        Save email to briefcase
      </button>

      {open && (
        <div className="space-y-2 rounded border border-border bg-card p-2.5 text-xs">
          {sharedMailbox.isShared && (
            <p role="note" className="rounded bg-warning/10 p-2 text-[11px] leading-relaxed text-foreground">
              You are viewing a shared mailbox
              {sharedMailbox.owner ? ` (${sharedMailbox.owner})` : ""}. Only save emails you are permitted to copy
              into your personal briefcase.
            </p>
          )}

          {loading ? (
            <p className="text-xs text-muted-foreground">
              <BreathMark pending size="sm" />
              Loading briefcases...
            </p>
          ) : briefcases.length === 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                No owned briefcases found. Create a briefcase in Elefant first.
              </p>
              <button
                type="button"
                onClick={() => void loadBriefcasesAndMailbox()}
                className="rounded border border-input px-2 py-1 text-[11px] text-foreground hover:bg-muted"
              >
                Refresh
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-foreground">Briefcase</span>
                <select
                  aria-label="Briefcase"
                  value={briefcaseId}
                  onChange={(e) => setBriefcaseId(e.target.value)}
                  className="w-full min-w-0 max-w-full rounded border border-input bg-background px-2 py-1 text-xs text-foreground focus:border-ring focus:outline-none"
                >
                  {briefcases.map((bc) => (
                    <option key={bc.id} value={bc.id}>
                      {bc.name}
                    </option>
                  ))}
                </select>
              </label>

              {attachments.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-foreground">Include attachments</p>
                  <ul className="space-y-1">
                    {attachments.map((att) => {
                      const eligible = att.attachmentType === "file" && !att.tooLarge && canReadAttachments();
                      return (
                        <li key={att.id} className="flex items-start gap-1.5 text-[11px]">
                          <input
                            type="checkbox"
                            id={`save-att-${att.id}`}
                            checked={eligible && selectedIds.has(att.id)}
                            disabled={!eligible || saving}
                            onChange={() => toggleAttachment(att.id)}
                            className="mt-0.5 shrink-0"
                          />
                          <label htmlFor={`save-att-${att.id}`} className="min-w-0 break-words text-foreground">
                            {att.name}
                            {att.tooLarge && (
                              <span className="ml-1 text-muted-foreground">(over 25 MB limit)</span>
                            )}
                            {!att.tooLarge && att.attachmentType === "cloud" && (
                              <span className="ml-1 text-muted-foreground">(cloud link)</span>
                            )}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || !briefcaseId}
                className="rounded bg-primary dark:bg-primary-foreground px-2.5 py-1 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90 disabled:opacity-50"
              >
                {saving ? <><BreathMark pending size="sm" />Saving...</> : "Save to briefcase"}
              </button>
            </div>
          )}

          {status && <p role="status" className="text-xs text-success">{status}</p>}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
              {upsell && planLimit && (
                <>
                  {" "}
                  <PopOutLink href={PRICING_URL}>See plans</PopOutLink>
                </>
              )}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
