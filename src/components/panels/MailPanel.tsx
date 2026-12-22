// ABOUTME: Outlook pane — writing: check citations and draft a reply; reading: summarise the thread.
// ABOUTME: Elefant mode when signed in, the user's own Gemini key otherwise; the panels are Word's, on the mail host.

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
import { isComposing, isMailboxReady, onItemChanged } from "@/lib/mailbox";
import { isPlanLimit, planIncludes } from "@/lib/plan-features";
import { fallbackNote } from "@/lib/models";

// /draft takes one prompt; this frames it as a reply, with the thread as its context.
const REPLY_PROMPT = "Draft the body of a reply to this email thread. The reply should:";
// Summaries ride on /review (and the free review agent), whose result carries a summary.
const SUMMARY_INSTRUCTIONS =
  "Summarise this email thread for a lawyer in a few sentences: who wants what, by when, and what is still open. Use only what the emails say.";

const NOT_IN_MESSAGE = "Open Elefant from an email in Outlook.";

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
        <ThreadSummary />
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
